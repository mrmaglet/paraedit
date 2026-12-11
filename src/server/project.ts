import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadProjectFromDirectory, saveProjectToDirectory, type InlangProject } from "@inlang/sdk";
import type { Catalog, Cell, CreateRequest, Declaration, Entry, ErrorCode, MessageDraft, RemoveKeysRequest, RemoveUnusedRequest, RenameRequest, SaveRequest, Snippet } from "../shared/types.ts";
import { isEditablePattern, patternToText, textToPattern, type LooseNode } from "../shared/text.ts";
import { draftVariables, plainDraft, representative, settleDeclarations, sortVariants } from "../shared/message.ts";
import { formatWithProjectPrettier } from "./format.ts";
import { compareKeys } from "../shared/filter.ts";
import { checkKey, indexKeys } from "../shared/create.ts";
import { findMessage } from "../shared/json.ts";
import { checkProject, type CheckReport } from "../shared/check.ts";

type Match =
  | { type: "literal-match"; key: string; value: string }
  | { type: "catchall-match"; key: string };

/** A request the user can fix; `code` and `params` let the UI translate it. */
export class UserError extends Error {
  constructor(
    readonly code: Exclude<ErrorCode, "unclosed" | "unopened" | "invalid_variable" | "invalid_expression" | "invalid_markup" | "internal">,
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
  /** Called when changes made by others were read from disk, once the catalog has them. */
  onReload: (() => void) | undefined;
  #sources: Source[] = [];
  /** Which source holds each key, and which holds each of its locales' messages. */
  #owners = new Map<string, { key: number; locales: Map<string, number> }>();
  #catalog: Catalog | undefined;
  #revision = 0;
  #queue: Promise<unknown> = Promise.resolve();
  /** File contents as paraglide-editor last read or wrote them, to tell our own writes from others'. */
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

  /** Reads everything from disk again, changed or not. */
  reload(): Promise<void> {
    return this.#enqueue(async () => {
      await this.#loadChanges();
      this.onReload?.();
    });
  }

  /** Reloads if a watched file differs from what paraglide-editor last saw. Resolves true if it reloaded. */
  reloadIfChanged(): Promise<boolean> {
    return this.#enqueue(async () => {
      if (this.#snapshotMatchesDisk()) return false;
      await this.#loadChanges();
      this.onReload?.();
      return true;
    });
  }

  /** A key's message in each language, as it is written in the files. Empty if the files aren't known (other plugins). */
  snippets(key: string): Record<string, Snippet> {
    const owner = this.#owners.get(key);
    if (!owner) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });
    const root = path.dirname(this.projectPath);
    const out: Record<string, Snippet> = {};
    for (const locale of this.catalog.locales) {
      const pattern = this.#sources[owner.locales.get(locale) ?? owner.key]?.pattern;
      if (!pattern) continue;
      const file = resolvePattern(root, pattern, locale);
      out[locale] = {
        file: path.relative(root, file).split(path.sep).join("/"),
        // As last read or written, so it agrees with the catalog.
        ...findMessage(this.#snapshot.get(file) ?? "", key),
      };
    }
    return out;
  }

  /** Checks the message files as they are on disk now (see shared/check.ts). */
  check(): Promise<CheckReport> {
    // In the queue, so the files aren't read halfway through a save.
    return this.#enqueue(async () => {
      const root = path.dirname(this.projectPath);
      const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");
      const settingsFile = path.join(this.projectPath, "settings.json");
      const settings = readSettings(this.projectPath);
      const catalog = this.#catalog;
      const baseLocale = typeof settings?.["baseLocale"] === "string" ? settings["baseLocale"] : (catalog?.baseLocale ?? "");
      const locales = settings ? settingsLocales(settings) : (catalog?.locales ?? []);
      const files = (settings ? pathPatterns(settings) : []).flatMap((pattern) =>
        locales.map((locale) => {
          const file = resolvePattern(root, pattern, locale);
          return { file: relative(file), locale, pattern, content: readOrNull(file) };
        }),
      );
      const report = checkProject({
        baseLocale,
        locales,
        files,
        settings: { file: relative(settingsFile), content: readOrNull(settingsFile) },
        loadErrors: catalog?.errors ?? [],
      });
      return { ...report, projectPath: this.projectPath, checkedAt: new Date().toISOString(), revision: catalog?.revision ?? 0 };
    });
  }

  save(request: SaveRequest): Promise<{ entry: Entry; revision: number }> {
    return this.#enqueue(() => this.#onLatest(() => this.#save(request)));
  }

  /** Takes away declarations no language uses (see #removeUnused). */
  removeUnused(request: RemoveUnusedRequest): Promise<{ removed: number; revision: number }> {
    return this.#enqueue(() => this.#onLatest(() => this.#removeUnused(request)));
  }

  /** Creates keys: all of them, or (on any problem) none. */
  create(request: CreateRequest): Promise<{ entries: Entry[]; revision: number }> {
    return this.#enqueue(() => this.#onLatest(() => this.#create(request)));
  }

  /** Gives keys new names (a folder is every key below it), all of them or none. */
  rename(request: RenameRequest): Promise<{ renamed: number; revision: number }> {
    return this.#enqueue(() => this.#onLatest(() => this.#rename(request)));
  }

  /** Takes keys away from every language, all of them or none. */
  removeKeys(request: RemoveKeysRequest): Promise<{ removed: number; revision: number }> {
    return this.#enqueue(() => this.#onLatest(() => this.#removeKeys(request)));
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

  /**
   * Runs a write on top of what is on disk. A save writes whole files from memory, so a change
   * made by others that the watcher hasn't reported yet would otherwise be overwritten.
   */
  async #onLatest<T>(write: () => Promise<T>): Promise<T> {
    if (this.#snapshotMatchesDisk()) return write();
    await this.#loadChanges();
    try {
      return await write();
    } finally {
      this.onReload?.();
    }
  }

  /** Loads files others may have changed, and may have left unreadable (half-written, or with a conflict from git). */
  async #loadChanges(): Promise<void> {
    try {
      await this.#load();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new UserError("reload_failed", `Could not reload the project: ${detail}`, { detail });
    }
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
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paraglide-editor-"));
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

  async #save(request: SaveRequest): Promise<{ entry: Entry; revision: number }> {
    const current = this.#catalog?.entries.find((e) => e.key === request.key);
    if (!current) throw new UserError("unknown_key", `Unknown key: ${request.key}`, { key: request.key });
    let messages: Record<string, MessageDraft>;
    let declarations: Declaration[] | undefined;
    if ("messages" in request) {
      messages = validateMessages(request.messages);
      declarations = request.declarations === undefined ? undefined : validateDeclarations(request.declarations);
    } else {
      // Plain text only goes to a message without variants; those are saved whole.
      const cell = current.cells[request.locale];
      if (cell?.variants || cell?.editable === false) {
        throw new UserError("not_editable", "This message has variants; save it with its variants.");
      }
      textToPattern(request.text);
      messages = { [request.locale]: plainDraft(request.text) };
    }

    // Every language's message after the save, to settle the key's variables.
    const after = new Map<string, MessageDraft>(Object.entries(current.cells).map(([l, cell]) => [l, cellDraft(cell)]));
    for (const [locale, draft] of Object.entries(messages)) after.set(locale, draft);
    const settled = settleDeclarations(declarations ?? current.declarations, [...after.values()]);

    const owner = this.#owners.get(request.key);
    // Each source (set of files) that holds one of the messages saves its own.
    const bySource = new Map<number, string[]>();
    for (const locale of Object.keys(messages)) {
      const index = owner?.locales.get(locale) ?? owner?.key ?? 0;
      bySource.set(index, [...(bySource.get(index) ?? []), locale]);
    }
    // The key's variables are shared: sources that hold the key but none of the saved languages still get them.
    if (owner && !bySource.has(owner.key)) bySource.set(owner.key, []);

    for (const [index, locales] of bySource) {
      const source = this.#sources[index];
      if (!source) throw new Error("Project is not loaded");
      const settings = await source.project.settings.get();
      for (const locale of locales) {
        if (!settings.locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });
      }
    }

    const before = this.#readFiles(this.#messageFiles());
    for (const [index, locales] of bySource) {
      const source = this.#sources[index]!;
      const db = source.project.db;
      const bundle = await db.selectFrom("inlang_bundle").select(["id"]).where("id", "=", request.key).executeTakeFirst();
      if (!bundle) {
        if (locales.length === 0) continue;
        throw new UserError("unknown_key", `Unknown key: ${request.key}`, { key: request.key });
      }
      await db.updateTable("inlang_bundle").set({ declarations: settled as never }).where("id", "=", request.key).execute();
      for (const locale of locales) await writeMessage(source.project, request.key, locale, messages[locale]!);
      await this.#writeSource(source);
    }
    await this.#formatChanged(before);

    this.#catalog = await this.#buildCatalog();
    this.#takeSnapshot();
    const entry = this.#catalog.entries.find((e) => e.key === request.key);
    if (!entry) throw new Error(`Key disappeared after save: ${request.key}`);
    return { entry, revision: this.#catalog.revision };
  }

  /**
   * Takes the named declarations away from their keys. Only those no language
   * uses, as a save would settle them: a name still in use, or already gone
   * (the check was older than the files), is left alone and not counted.
   */
  async #removeUnused(request: RemoveUnusedRequest): Promise<{ removed: number; revision: number }> {
    const before = this.#readFiles(this.#messageFiles());
    const touched = new Set<number>();
    let removed = 0;
    for (const [key, targets] of Map.groupBy(request.variables, (v) => v.key)) {
      const current = this.catalog.entries.find((e) => e.key === key);
      const owner = this.#owners.get(key);
      if (!current || !owner) continue;
      const needed = new Set(settleDeclarations(current.declarations, Object.values(current.cells).map(cellDraft)).map((d) => d.name));
      const names = new Set(targets.map((t) => t.name).filter((name) => !needed.has(name) && current.declarations.some((d) => d.name === name)));
      if (names.size === 0) continue;
      const declarations = current.declarations.filter((d) => !names.has(d.name));
      // Every source that holds a language of the key writes its declarations.
      for (const index of new Set([owner.key, ...owner.locales.values()])) {
        const source = this.#sources[index];
        if (!source) continue;
        await source.project.db.updateTable("inlang_bundle").set({ declarations: declarations as never }).where("id", "=", key).execute();
        touched.add(index);
      }
      removed += names.size;
    }
    if (touched.size === 0) return { removed, revision: this.catalog.revision };
    for (const index of touched) await this.#writeSource(this.#sources[index]!);
    await this.#formatChanged(before);
    this.#catalog = await this.#buildCatalog();
    this.#takeSnapshot();
    return { removed, revision: this.catalog.revision };
  }

  async #create(request: CreateRequest): Promise<{ entries: Entry[]; revision: number }> {
    const index = indexKeys(this.catalog.entries.map((e) => e.key));
    const { locales } = this.catalog;
    // A text and a folder with the same name ("a" and "a.b") share a place in the JSON.
    let shared = false;
    const added = new Set<string>();
    const keys = request.keys.map(({ key, declarations, messages }) => {
      const { error } = checkKey(key, index);
      if (error?.code === "exists" || added.has(key)) throw new UserError("duplicate_key", `The key already exists: ${key}`, { key });
      if (error) throw new UserError("invalid_key", `Not a valid key: ${key}`, { key });
      added.add(key);
      const drafts = validateMessages(messages);
      if (Object.keys(drafts).length === 0) throw invalid(`${key}: a key needs a message in at least one language`);
      for (const locale of Object.keys(drafts)) {
        if (!locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });
      }
      return { key, drafts, declarations: settleDeclarations(validateDeclarations(declarations ?? []), Object.values(drafts)) };
    });
    const all = indexKeys([...index.keys, ...added]);
    for (const key of added) {
      const check = checkKey(key, all);
      if (check.underText || check.overFolder) shared = true;
    }
    const source = request.source === undefined ? this.#sources[0] : this.#sources.find((s) => s.pattern === request.source);
    if (!source) throw new UserError("unknown_pattern", `Not linked: ${request.source}`, { pattern: request.source ?? "" });

    const before = this.#readFiles(this.#messageFiles());
    try {
      for (const { key, drafts, declarations } of keys) {
        await source.project.db.insertInto("inlang_bundle").values({ id: key, declarations: declarations as never }).execute();
        for (const [locale, draft] of Object.entries(drafts)) await writeMessage(source.project, key, locale, draft);
      }
      await this.#writeSource(source);
      await this.#formatChanged(before);
      if (shared && source.pattern) {
        // Not every version of the plugin can write both; look in the files to be sure nothing was lost.
        const root = path.dirname(this.projectPath);
        for (const locale of locales) {
          const file = resolvePattern(root, source.pattern, locale);
          const now = new Set(keysInFile(readOrNull(file)));
          const expected = [...keysInFile(before.get(file) ?? null), ...keys.filter((k) => k.drafts[locale]).map((k) => k.key)];
          if (!expected.every((k) => now.has(k))) {
            throw new UserError("create_failed", "The plugin can't store a text and a folder with the same name. Nothing was changed.");
          }
        }
      }
      this.#catalog = await this.#buildCatalog();
      this.#takeSnapshot();
    } catch (error) {
      await this.#restore(before);
      throw error;
    }
    return { entries: this.catalog.entries.filter((e) => added.has(e.key)), revision: this.catalog.revision };
  }

  /** Puts the files back as they were and starts over from them, so nothing half-made is left in memory either. */
  async #restore(before: Map<string, string | null>): Promise<void> {
    for (const [file, content] of before) {
      if (readOrNull(file) === content) continue;
      if (content === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, content);
    }
    await this.#load();
  }

  /** The sources that hold something of a key: its bundle, and each language's message. */
  #sourcesOf(key: string): number[] {
    const owner = this.#owners.get(key);
    return owner ? [...new Set([owner.key, ...owner.locales.values()])] : [];
  }

  async #rename(request: RenameRequest): Promise<{ renamed: number; revision: number }> {
    const renames = request.renames.filter((r) => r.from !== r.to);
    const moving = new Set(renames.map((r) => r.from));
    for (const { from } of renames) {
      if (!this.#owners.has(from)) throw new UserError("unknown_key", `Unknown key: ${from}`, { key: from });
    }
    // The keys that stay put, then the new names one by one: the same rules as when a key is created.
    const staying = this.catalog.entries.map((e) => e.key).filter((k) => !moving.has(k));
    const added = new Set<string>();
    for (const { to } of renames) {
      const { error } = checkKey(to, indexKeys([...staying, ...added]));
      if (error?.code === "exists" || added.has(to)) throw new UserError("duplicate_key", `The key already exists: ${to}`, { key: to });
      if (error) throw new UserError("invalid_key", `Not a valid key: ${to}`, { key: to });
      added.add(to);
    }
    if (renames.length === 0) return { renamed: 0, revision: this.catalog.revision };
    const all = indexKeys([...staying, ...added]);
    const shared = [...added].some((key) => {
      const check = checkKey(key, all);
      return check.underText || check.overFolder;
    });

    const before = this.#readFiles(this.#messageFiles());
    const touched = new Set<number>();
    try {
      // Two steps, so a key can take the name another one has just left.
      const temporary = renames.map((r, i) => ({ ...r, via: `\u0000rename-${i}` }));
      for (const step of ["via", "to"] as const) {
        for (const r of temporary) {
          const [source, target] = step === "via" ? [r.from, r.via] : [r.via, r.to];
          for (const index of this.#sourcesOf(r.from)) {
            const { db } = this.#sources[index]!.project;
            const bundle = await db.selectFrom("inlang_bundle").select(["declarations"]).where("id", "=", source).executeTakeFirst();
            if (!bundle) continue;
            await db.insertInto("inlang_bundle").values({ id: target, declarations: bundle.declarations as never }).execute();
            await db.updateTable("inlang_message").set({ bundle_id: target }).where("bundle_id", "=", source).execute();
            await db.deleteFrom("inlang_bundle").where("id", "=", source).execute();
            touched.add(index);
          }
        }
      }
      for (const index of touched) await this.#writeSource(this.#sources[index]!);
      await this.#formatChanged(before);
      const expected = new Map(renames.map((r) => [r.to, Object.keys(this.catalog.entries.find((e) => e.key === r.from)?.cells ?? {}).sort().join()]));
      this.#catalog = await this.#buildCatalog();
      this.#takeSnapshot();
      // Not every version of the plugin can write a text and a folder with the same name; make sure nothing was lost.
      const lost = this.catalog.entries.filter((e) => expected.has(e.key) && Object.keys(e.cells).sort().join() !== expected.get(e.key)).length;
      if (shared && (lost > 0 || renames.some((r) => !this.#owners.has(r.to)))) {
        throw new UserError("create_failed", "The plugin can't store a text and a folder with the same name. Nothing was changed.");
      }
    } catch (error) {
      await this.#restore(before);
      throw error;
    }
    return { renamed: renames.length, revision: this.catalog.revision };
  }

  async #removeKeys(request: RemoveKeysRequest): Promise<{ removed: number; revision: number }> {
    const keys = [...new Set(request.keys)];
    for (const key of keys) {
      if (!this.#owners.has(key)) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });
    }
    if (keys.length === 0) return { removed: 0, revision: this.catalog.revision };
    const before = this.#readFiles(this.#messageFiles());
    const touched = new Set<number>();
    try {
      for (const key of keys) {
        for (const index of this.#sourcesOf(key)) {
          const { db } = this.#sources[index]!.project;
          const messages = await db.selectFrom("inlang_message").select(["id"]).where("bundle_id", "=", key).execute();
          for (const { id } of messages) await db.deleteFrom("inlang_variant").where("message_id", "=", id).execute();
          await db.deleteFrom("inlang_message").where("bundle_id", "=", key).execute();
          await db.deleteFrom("inlang_bundle").where("id", "=", key).execute();
          touched.add(index);
        }
      }
      for (const index of touched) await this.#writeSource(this.#sources[index]!);
      await this.#formatChanged(before);
      this.#catalog = await this.#buildCatalog();
      this.#takeSnapshot();
    } catch (error) {
      await this.#restore(before);
      throw error;
    }
    return { removed: keys.length, revision: this.catalog.revision };
  }

  async #writeSource(source: Source): Promise<void> {
    const dir = source.temp ? path.join(source.temp, "project.inlang") : this.projectPath;
    await saveProjectToDirectory({ project: source.project, path: dir, fs });
  }

  /** Formats the message files that differ from `before` with the project's Prettier, if it has one. */
  async #formatChanged(before: Map<string, string | null>): Promise<void> {
    for (const [file, content] of this.#readFiles(this.#messageFiles())) {
      if (content !== null && content !== before.get(file)) await formatWithProjectPrettier(file);
    }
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
        db.selectFrom("inlang_bundle").select(["id", "declarations"]).execute(),
        db.selectFrom("inlang_message").select(["id", "bundle_id", "locale", "selectors"]).execute(),
        db.selectFrom("inlang_variant").select(["id", "message_id", "matches", "pattern"]).execute(),
        source.project.errors.get(),
      ]);
      for (const e of sourceErrors) errors.push(e.message || String(e));

      const variantsByMessage = Map.groupBy(variants, (v) => v.message_id);
      const bundleIds = new Set(bundles.map((b) => b.id));
      const declarationsOf = new Map(bundles.map((b) => [b.id, (b.declarations ?? []) as unknown as Declaration[]]));
      for (const id of bundleIds) {
        if (entries.has(id)) {
          errors.push(`The key "${id}" is in the files of both ${entries.get(id)!.source} and ${source.pattern}; paraglide-editor edits the first.`);
          continue;
        }
        const declarations = declarationsOf.get(id) ?? [];
        entries.set(id, several ? { key: id, cells: {}, declarations, source: source.pattern } : { key: id, cells: {}, declarations });
        owners.set(id, { key: index, locales: new Map() });
      }
      for (const message of messages) {
        const entry = entries.get(message.bundle_id);
        const owner = owners.get(message.bundle_id);
        if (!entry || !owner || !bundleIds.has(message.bundle_id) || entry.cells[message.locale]) continue;
        entry.cells[message.locale] = toCell(
          message.selectors.map((s) => s.name),
          (variantsByMessage.get(message.id) ?? []) as { matches: Match[]; pattern: unknown }[],
          entry.declarations,
        );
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

/** Writes one language's message of an existing key to the project's database, replacing the one it had. */
async function writeMessage(project: InlangProject, key: string, locale: string, draft: MessageDraft): Promise<void> {
  const { db } = project;
  const selectors = draft.selectors.map((name) => ({ type: "variable-reference" as const, name }));
  const existing = await db.selectFrom("inlang_message").select(["id"]).where("bundle_id", "=", key).where("locale", "=", locale).executeTakeFirst();
  let messageId: string;
  if (existing) {
    messageId = existing.id;
    await db.updateTable("inlang_message").set({ selectors }).where("id", "=", messageId).execute();
    await db.deleteFrom("inlang_variant").where("message_id", "=", messageId).execute();
  } else {
    const created = await db.insertInto("inlang_message").values({ bundle_id: key, locale, selectors }).returning("id").executeTakeFirstOrThrow();
    messageId = created.id;
  }
  for (const variant of draft.variants) {
    const matches = draft.selectors.map((name) => {
      const value = variant.match[name] ?? "*";
      return value === "*" ? { type: "catchall-match" as const, key: name } : { type: "literal-match" as const, key: name, value };
    });
    await db
      .insertInto("inlang_variant")
      .values({ message_id: messageId, matches, pattern: textToPattern(variant.text) as never })
      .execute();
  }
}

function toCell(selectors: string[], variants: { matches: Match[]; pattern: unknown }[], declarations: Declaration[]): Cell {
  const only = variants[0];
  const editable = variants.every((v) => isEditablePattern(v.pattern as LooseNode[]));
  if (variants.length === 1 && only && selectors.length === 0 && only.matches.length === 0) {
    const text = patternToText(only.pattern as LooseNode[]);
    return { text, editable, variables: draftVariables({ text }, declarations) };
  }
  const listed = variants.map((v) => ({
    match: Object.fromEntries([
      ...selectors.map((s) => [s, "*"]),
      ...v.matches.filter((m) => selectors.includes(m.key)).map((m) => [m.key, m.type === "literal-match" ? m.value : "*"]),
    ]) as Record<string, string>,
    text: patternToText(v.pattern as LooseNode[]),
  }));
  const sorted = sortVariants(listed, selectors, declarations);
  return {
    text: representative(sorted, selectors)?.text ?? "",
    editable,
    variables: draftVariables({ selectors, variants: sorted }, declarations),
    selectors,
    variants: sorted,
  };
}

/** A cell as the message it is, for saving it again. */
function cellDraft(cell: Cell): MessageDraft {
  return cell.variants ? { selectors: cell.selectors ?? [], variants: cell.variants } : plainDraft(cell.text);
}

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

function invalid(detail: string): UserError {
  return new UserError("invalid_message", `Invalid message: ${detail}`, { detail });
}

/** Checks the shape of saved messages; texts are parsed (TextSyntaxError) on the way in. */
function validateMessages(messages: Record<string, unknown>): Record<string, MessageDraft> {
  const out: Record<string, MessageDraft> = {};
  for (const [locale, value] of Object.entries(messages)) {
    const draft = value as Partial<MessageDraft> | null;
    if (!draft || !Array.isArray(draft.selectors) || !Array.isArray(draft.variants)) throw invalid(`${locale}: expected { selectors, variants }`);
    const selectors = draft.selectors;
    if (!selectors.every((s): s is string => typeof s === "string" && NAME.test(s))) throw invalid(`${locale}: invalid selector`);
    if (new Set(selectors).size !== selectors.length) throw invalid(`${locale}: a selector is listed twice`);
    if (draft.variants.length === 0) throw invalid(`${locale}: a message needs at least one variant`);
    if (selectors.length === 0 && draft.variants.length !== 1) throw invalid(`${locale}: without selectors a message has one variant`);
    const seen = new Set<string>();
    const variants = draft.variants.map((v) => {
      if (!v || typeof v.text !== "string" || typeof v.match !== "object" || v.match === null) throw invalid(`${locale}: expected { match, text }`);
      const match: Record<string, string> = {};
      for (const s of selectors) {
        const m = (v.match as Record<string, unknown>)[s] ?? "*";
        if (typeof m !== "string" || m.trim() === "" || /[,=]/.test(m)) throw invalid(`${locale}: invalid value for ${s}`);
        match[s] = m.trim();
      }
      const id = selectors.map((s) => match[s]).join("\u0000");
      if (seen.has(id)) throw invalid(`${locale}: two variants match the same values`);
      seen.add(id);
      textToPattern(v.text);
      return { match, text: v.text };
    });
    out[locale] = { selectors, variants };
  }
  return out;
}

function validateDeclarations(value: unknown): Declaration[] {
  if (!Array.isArray(value)) throw invalid("declarations must be a list");
  const names = new Set<string>();
  return value.map((d: Partial<Declaration> & { value?: { arg?: { type?: string; name?: string; value?: string }; annotation?: { name?: string; options?: unknown[] } } }) => {
    if (!d || typeof d.name !== "string" || !NAME.test(d.name) || names.has(d.name)) throw invalid("invalid or repeated variable name");
    names.add(d.name);
    if (d.type === "input-variable") return { type: "input-variable", name: d.name };
    if (d.type !== "local-variable" || !d.value?.arg) throw invalid(`${d.name}: unknown declaration`);
    const { arg, annotation } = d.value;
    if (arg.type === "variable-reference" ? typeof arg.name !== "string" || !NAME.test(arg.name) : arg.type !== "literal" || typeof arg.value !== "string") {
      throw invalid(`${d.name}: invalid value`);
    }
    if (annotation !== undefined) {
      if (typeof annotation.name !== "string" || !/^[\p{L}_][\p{L}\p{N}_:.-]*$/u.test(annotation.name) || !Array.isArray(annotation.options)) {
        throw invalid(`${d.name}: invalid function`);
      }
      for (const o of annotation.options as { name?: unknown; value?: { type?: string; name?: unknown; value?: unknown } }[]) {
        const ok =
          typeof o?.name === "string" &&
          /^[^\s=|{}$]+$/.test(o.name) &&
          (o.value?.type === "literal" ? typeof o.value.value === "string" && !/\s/.test(o.value.value) : o.value?.type === "variable-reference" && typeof o.value.name === "string");
        if (!ok) throw invalid(`${d.name}: invalid option`);
      }
    }
    return d as Declaration;
  });
}

/** The dotted keys in a message file, however they are nested. */
function keysInFile(content: string | null): string[] {
  if (content === null) return [];
  const visit = (value: unknown, key: string): string[] =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.entries(value).flatMap(([name, child]) => visit(child, key ? `${key}.${name}` : name))
      : [key];
  return visit(JSON.parse(content), "");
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
