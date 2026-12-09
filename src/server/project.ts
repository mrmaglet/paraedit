import fs from "node:fs";
import os from "node:os";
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
 * One set of message files (one pathPattern), loaded as its own inlang project.
 * With a single pathPattern that is the real project.inlang. With several,
 * each gets a private copy of the settings in a temporary folder, because
 * inlang merges an array of pathPatterns and on save writes every message of
 * a locale to each of that locale's files. Loading them apart keeps each key
 * in the file it came from.
 */
type Source = {
  pattern: string;
  project: InlangProject;
  /** The temporary folder to delete on close; undefined for the real project. */
  temp: string | undefined;
};

/**
 * Owns the loaded inlang project. All loads and saves run one at a time
 * through `queue`, so a reload never interleaves with a save.
 */
export class ProjectStore {
  readonly projectPath: string;
  #sources: Source[] = [];
  /** Which source holds each key, and which holds each of its locales' messages. */
  #owners = new Map<string, { key: number; locales: Map<string, number> }>();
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

  /** Runs `task` between loads and saves, then reloads if it changed any watched file. */
  change<T>(task: () => Promise<T> | T): Promise<T> {
    return this.#enqueue(async () => {
      const result = await task();
      if (!this.#snapshotMatchesDisk()) await this.#load();
      return result;
    });
  }

  async close(): Promise<void> {
    await this.#enqueue(() => this.#closeSources(this.#sources));
    this.#sources = [];
  }

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #load(): Promise<Catalog> {
    const previous = this.#sources;
    this.#sources = await this.#loadSources();
    await this.#closeSources(previous);
    this.#catalog = await this.#buildCatalog();
    this.#takeSnapshot();
    return this.#catalog;
  }

  async #loadSources(): Promise<Source[]> {
    const settings = readSettings(this.projectPath);
    const patterns = settings ? pathPatterns(settings) : [];
    if (!settings || patterns.length <= 1) {
      const project = await loadProjectFromDirectory({ path: this.projectPath, fs });
      return [{ pattern: patterns[0] ?? "", project, temp: undefined }];
    }
    const root = path.dirname(this.projectPath);
    const sources: Source[] = [];
    try {
      for (const pattern of patterns) {
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paraedit-"));
        const dir = path.join(temp, "project.inlang");
        fs.mkdirSync(dir);
        // Reuse the downloaded plugins instead of fetching them again.
        const cache = path.join(this.projectPath, "cache");
        if (fs.existsSync(cache)) fs.cpSync(cache, path.join(dir, "cache"), { recursive: true });
        // Point the pattern back at the real files, relative to the temporary folder.
        let relative = path.relative(temp, path.resolve(root, pattern)).split(path.sep).join("/");
        if (!path.isAbsolute(relative) && !relative.startsWith(".")) relative = `./${relative}`;
        const copy = { ...settings, "plugin.inlang.messageFormat": { ...messageFormat(settings), pathPattern: relative } };
        fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(copy, null, 2));
        try {
          sources.push({ pattern, project: await loadProjectFromDirectory({ path: dir, fs }), temp });
        } catch (error) {
          fs.rmSync(temp, { recursive: true, force: true });
          throw error;
        }
      }
    } catch (error) {
      await this.#closeSources(sources);
      throw error;
    }
    return sources;
  }

  async #closeSources(sources: Source[]): Promise<void> {
    for (const source of sources) {
      await source.project.close().catch(() => undefined);
      if (source.temp) fs.rmSync(source.temp, { recursive: true, force: true });
    }
  }

  async #save({ key, locale, text }: SaveRequest): Promise<{ entry: Entry; revision: number }> {
    const owner = this.#owners.get(key);
    const source = this.#sources[owner?.locales.get(locale) ?? owner?.key ?? 0];
    if (!source) throw new Error("Project is not loaded");
    const project = source.project;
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
    const dir = source.temp ? path.join(source.temp, "project.inlang") : this.projectPath;
    await saveProjectToDirectory({ project, path: dir, fs });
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
    const first = this.#sources[0];
    if (!first) throw new Error("Project is not loaded");
    const settings = await first.project.settings.get();
    const several = this.#sources.length > 1;
    const entries = new Map<string, Entry>();
    const owners = new Map<string, { key: number; locales: Map<string, number> }>();
    const errors: string[] = [];

    for (const [index, source] of this.#sources.entries()) {
      const db = source.project.db;
      const [bundles, messages, variants, sourceErrors] = await Promise.all([
        db.selectFrom("inlang_bundle").select(["id"]).execute(),
        db.selectFrom("inlang_message").select(["id", "bundle_id", "locale", "selectors"]).execute(),
        db.selectFrom("inlang_variant").select(["id", "message_id", "matches", "pattern"]).execute(),
        source.project.errors.get(),
      ]);
      for (const e of sourceErrors) errors.push(e.message || String(e));

      const variantsByMessage = Map.groupBy(variants, (v) => v.message_id);
      const bundleIds = new Set(bundles.map((b) => b.id));
      for (const id of bundleIds) {
        if (entries.has(id)) {
          errors.push(`The key "${id}" is in the files of both ${entries.get(id)!.source} and ${source.pattern}; paraedit edits the first.`);
          continue;
        }
        entries.set(id, several ? { key: id, cells: {}, source: source.pattern } : { key: id, cells: {} });
        owners.set(id, { key: index, locales: new Map() });
      }
      for (const message of messages) {
        const entry = entries.get(message.bundle_id);
        const owner = owners.get(message.bundle_id);
        if (!entry || !owner || !bundleIds.has(message.bundle_id) || entry.cells[message.locale]) continue;
        entry.cells[message.locale] = toCell(message.selectors.length, variantsByMessage.get(message.id) ?? []);
        owner.locales.set(message.locale, index);
      }
    }
    this.#owners = owners;

    const parent = path.dirname(this.projectPath);
    return {
      projectPath: this.projectPath,
      baseLocale: settings.baseLocale,
      locales: [settings.baseLocale, ...settings.locales.filter((l) => l !== settings.baseLocale)],
      files: this.#messageFiles().map((f) => path.relative(parent, f)),
      patterns: this.#sources.map((s) => s.pattern).filter(Boolean),
      entries: [...entries.values()].sort((a, b) => compareKeys(a.key, b.key)),
      errors,
      revision: ++this.#revision,
    };
  }

  /** Message files from the message-format plugin's pathPattern, one per locale. */
  #messageFiles(): string[] {
    const settings = readSettings(this.projectPath);
    if (!settings) return [];
    const parent = path.dirname(this.projectPath);
    return pathPatterns(settings).flatMap((pattern) =>
      settingsLocales(settings).map((locale) => resolvePattern(parent, pattern, locale)),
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

export function messageFormat(settings: Record<string, unknown>): Record<string, unknown> {
  const plugin = settings["plugin.inlang.messageFormat"];
  return plugin && typeof plugin === "object" ? (plugin as Record<string, unknown>) : {};
}

/** The message-format plugin's pathPattern(s), always as a list. */
export function pathPatterns(settings: Record<string, unknown>): string[] {
  const pattern = messageFormat(settings)["pathPattern"];
  return [pattern ?? []].flat().filter((p): p is string => typeof p === "string");
}

export function settingsLocales(settings: Record<string, unknown>): string[] {
  const locales = settings["locales"];
  return Array.isArray(locales) ? locales.filter((l): l is string => typeof l === "string") : [];
}

/** The absolute file a pathPattern gives for a locale. */
export function resolvePattern(root: string, pattern: string, locale: string): string {
  return path.resolve(root, pattern.replaceAll("{locale}", locale).replaceAll("{languageTag}", locale));
}

export function readSettings(projectPath: string): Record<string, unknown> | undefined {
  const raw = readOrNull(path.join(projectPath, "settings.json"));
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
