import fs from "node:fs";
import path from "node:path";
import { loadProjectFromDirectory, saveProjectToDirectory, type InlangProject } from "@inlang/sdk";
import type { Catalog, Cell, Entry, ErrorCode, SaveRequest } from "../shared/types.ts";
import {
  isSimplePattern,
  patternToText,
  patternVariables,
  textToPattern,
  type PatternNode,
} from "../shared/text.ts";
import { formatWithProjectPrettier } from "./format.ts";
import { compareKeys } from "../shared/filter.ts";

type Match =
  | { type: "literal-match"; key: string; value: string }
  | { type: "catchall-match"; key: string };

/** A request the user can fix; `code` and `params` let the UI translate it. */
export class UserError extends Error {
  constructor(
    readonly code: Exclude<ErrorCode, "unclosed" | "unopened" | "invalid_variable" | "internal">,
    message: string,
    readonly params: Record<string, string> = {},
  ) {
    super(message);
  }
}

/**
 * Owns the loaded inlang project. All loads and saves run one at a time
 * through `queue`, so a reload never interleaves with a save.
 */
export class ProjectStore {
  readonly projectPath: string;
  #project: InlangProject | undefined;
  #catalog: Catalog | undefined;
  #revision = 0;
  #queue: Promise<unknown> = Promise.resolve();
  /** File contents as paraedit last read or wrote them, to tell our own writes from others'. */
  #snapshot = new Map<string, string | null>();

  constructor(projectPath: string) {
    this.projectPath = path.resolve(projectPath);
  }

  get catalog(): Catalog {
    if (!this.#catalog) throw new Error("Project is not loaded");
    return this.#catalog;
  }

  /** Files whose changes should trigger a reload: settings.json and all message files. */
  get watchedFiles(): string[] {
    return [path.join(this.projectPath, "settings.json"), ...this.#messageFiles()];
  }

  load(): Promise<Catalog> {
    return this.#enqueue(() => this.#load());
  }

  /** Reloads if a watched file differs from what paraedit last saw. Resolves true if it reloaded. */
  reloadIfChanged(): Promise<boolean> {
    return this.#enqueue(async () => {
      if (this.#snapshotMatchesDisk()) return false;
      await this.#load();
      return true;
    });
  }

  save(request: SaveRequest): Promise<{ entry: Entry; revision: number }> {
    return this.#enqueue(() => this.#save(request));
  }

  async close(): Promise<void> {
    await this.#enqueue(async () => {
      await this.#project?.close();
      this.#project = undefined;
    });
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #load(): Promise<Catalog> {
    const previous = this.#project;
    this.#project = await loadProjectFromDirectory({ path: this.projectPath, fs });
    await previous?.close();
    this.#catalog = await this.#buildCatalog();
    this.#takeSnapshot();
    return this.#catalog;
  }

  async #save({ key, locale, text }: SaveRequest): Promise<{ entry: Entry; revision: number }> {
    const project = this.#project;
    if (!project) throw new Error("Project is not loaded");
    const settings = await project.settings.get();
    if (!settings.locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });

    const pattern = textToPattern(text);
    const db = project.db;

    const bundle = await db
      .selectFrom("inlang_bundle")
      .select(["id", "declarations"])
      .where("id", "=", key)
      .executeTakeFirst();
    if (!bundle) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });

    const message = await db
      .selectFrom("inlang_message")
      .select(["id", "selectors"])
      .where("bundle_id", "=", key)
      .where("locale", "=", locale)
      .executeTakeFirst();

    if (message) {
      const variants = await db
        .selectFrom("inlang_variant")
        .select(["id", "matches", "pattern"])
        .where("message_id", "=", message.id)
        .execute();
      const only = variants[0];
      if (
        variants.length !== 1 ||
        !only ||
        message.selectors.length > 0 ||
        only.matches.length > 0 ||
        !isSimplePattern(only.pattern as PatternNode[])
      ) {
        throw new UserError("not_editable", "This message has variants or functions and can't be edited in paraedit yet.");
      }
      await db.updateTable("inlang_variant").set({ pattern }).where("id", "=", only.id).execute();
    } else {
      const created = await db
        .insertInto("inlang_message")
        .values({ bundle_id: key, locale })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db.insertInto("inlang_variant").values({ message_id: created.id, pattern }).execute();
    }

    // Keep the bundle's input declarations in step with the variables used.
    const declared = new Set(bundle.declarations.map((d) => d.name));
    const added = patternVariables(pattern).filter((name) => !declared.has(name));
    if (added.length > 0) {
      await db
        .updateTable("inlang_bundle")
        .set({
          declarations: [
            ...bundle.declarations,
            ...added.map((name) => ({ type: "input-variable" as const, name })),
          ],
        })
        .where("id", "=", key)
        .execute();
    }

    const before = this.#readFiles(this.#messageFiles());
    await saveProjectToDirectory({ project, path: this.projectPath, fs });
    const after = this.#readFiles(this.#messageFiles());
    const changed = [...after].filter(([file, content]) => content !== null && content !== before.get(file));
    for (const [file] of changed) await formatWithProjectPrettier(file);

    this.#catalog = await this.#buildCatalog();
    this.#takeSnapshot();
    const entry = this.#catalog.entries.find((e) => e.key === key);
    if (!entry) throw new Error(`Key disappeared after save: ${key}`);
    return { entry, revision: this.#catalog.revision };
  }

  async #buildCatalog(): Promise<Catalog> {
    const project = this.#project;
    if (!project) throw new Error("Project is not loaded");
    const settings = await project.settings.get();
    const db = project.db;

    const [bundles, messages, variants, errors] = await Promise.all([
      db.selectFrom("inlang_bundle").select(["id"]).execute(),
      db.selectFrom("inlang_message").select(["id", "bundle_id", "locale", "selectors"]).execute(),
      db.selectFrom("inlang_variant").select(["id", "message_id", "matches", "pattern"]).execute(),
      project.errors.get(),
    ]);

    const variantsByMessage = Map.groupBy(variants, (v) => v.message_id);
    const entries = new Map<string, Entry>(bundles.map((b) => [b.id, { key: b.id, cells: {} }]));

    for (const message of messages) {
      const entry = entries.get(message.bundle_id);
      if (!entry) continue;
      entry.cells[message.locale] = toCell(message.selectors.length, variantsByMessage.get(message.id) ?? []);
    }

    const parent = path.dirname(this.projectPath);
    return {
      projectPath: this.projectPath,
      baseLocale: settings.baseLocale,
      locales: [settings.baseLocale, ...settings.locales.filter((l) => l !== settings.baseLocale)],
      files: this.#messageFiles().map((f) => path.relative(parent, f)),
      entries: [...entries.values()].sort((a, b) => compareKeys(a.key, b.key)),
      errors: errors.map((e) => e.message || String(e)),
      revision: ++this.#revision,
    };
  }

  /** Message files from the message-format plugin's pathPattern, one per locale. */
  #messageFiles(): string[] {
    const settings = readSettings(this.projectPath);
    const plugin = settings?.["plugin.inlang.messageFormat"] as { pathPattern?: string | string[] } | undefined;
    const patterns = plugin?.pathPattern === undefined ? [] : [plugin.pathPattern].flat();
    const locales = Array.isArray(settings?.["locales"]) ? (settings["locales"] as string[]) : [];
    const parent = path.dirname(this.projectPath);
    return patterns.flatMap((pattern) =>
      locales.map((locale) =>
        path.resolve(parent, pattern.replaceAll("{locale}", locale).replaceAll("{languageTag}", locale)),
      ),
    );
  }

  #readFiles(files: string[]): Map<string, string | null> {
    return new Map(files.map((file) => [file, readOrNull(file)]));
  }

  #takeSnapshot(): void {
    this.#snapshot = this.#readFiles(this.watchedFiles);
  }

  #snapshotMatchesDisk(): boolean {
    const files = this.watchedFiles;
    if (files.length !== this.#snapshot.size) return false;
    return files.every((file) => this.#snapshot.get(file) === readOrNull(file));
  }
}

function toCell(
  selectorCount: number,
  variants: { matches: Match[]; pattern: unknown }[],
): Cell {
  const only = variants[0];
  if (variants.length === 1 && only && selectorCount === 0 && only.matches.length === 0) {
    const pattern = only.pattern as PatternNode[];
    return { text: patternToText(pattern), editable: isSimplePattern(pattern), variables: patternVariables(pattern) };
  }
  const variables = new Set<string>();
  for (const v of variants) for (const name of patternVariables(v.pattern as PatternNode[])) variables.add(name);
  return {
    text: "",
    editable: false,
    variables: [...variables],
    variants: variants.map((v) => ({
      match: v.matches.map((m) => (m.type === "literal-match" ? `${m.key}=${m.value}` : `${m.key}=*`)).join(", ") || "*",
      text: patternToText(v.pattern as PatternNode[]),
    })),
  };
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readSettings(projectPath: string): Record<string, unknown> | undefined {
  const raw = readOrNull(path.join(projectPath, "settings.json"));
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
