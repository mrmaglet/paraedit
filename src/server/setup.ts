/**
 * Linking message files: the message-format plugin's pathPatterns and the
 * project's locales in project.inlang/settings.json, plus files on disk that
 * could be linked.
 */
import fs from "node:fs";
import path from "node:path";
import type { LinkedFile, Setup, SetupAction, Suggestion } from "../shared/types.ts";
import { messageFormat, pathPatterns, readSettings, resolvePattern, settingsLocales, UserError } from "./project.ts";
import { formatWithProjectPrettier } from "./format.ts";

export const MESSAGE_SCHEMA = "https://inlang.com/schema/inlang-message-format";

/** Folders never scanned for message files. */
export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".svelte-kit", ".next", ".output", "coverage"]);

export function readSetup(projectPath: string): Setup {
  const settings = requireSettings(projectPath);
  const root = path.dirname(projectPath);
  const locales = settingsLocales(settings);
  const patterns = pathPatterns(settings);
  return {
    root,
    settingsFile: path.join(projectPath, "settings.json"),
    baseLocale: typeof settings["baseLocale"] === "string" ? settings["baseLocale"] : (locales[0] ?? ""),
    locales,
    patterns: patterns.map((pattern) => ({
      pattern,
      files: locales.map((locale) => linkedFile(root, pattern, locale)),
    })),
    suggestions: suggest(root, projectPath, patterns, locales),
  };
}

export async function applySetup(projectPath: string, change: SetupAction): Promise<void> {
  const settings = requireSettings(projectPath);
  const root = path.dirname(projectPath);
  const patterns = pathPatterns(settings);
  const locales = settingsLocales(settings);

  switch (change.action) {
    case "add_pattern": {
      const pattern = normalizePattern(root, change.pattern);
      if (patterns.some((p) => samePattern(root, p, pattern))) {
        throw new UserError("duplicate_pattern", `Already linked: ${pattern}`, { pattern });
      }
      setPatterns(settings, [...patterns, pattern]);
      await writeSettings(projectPath, settings);
      return;
    }
    case "remove_pattern": {
      if (!patterns.includes(change.pattern)) throw unknownPattern(change.pattern);
      if (patterns.length === 1) throw new UserError("last_pattern", "The project needs at least one pathPattern.");
      setPatterns(settings, patterns.filter((p) => p !== change.pattern));
      await writeSettings(projectPath, settings);
      return;
    }
    case "add_locale": {
      const locale = canonicalLocale(change.locale);
      if (locales.some((l) => l.toLowerCase() === locale.toLowerCase())) {
        throw new UserError("duplicate_locale", `The project already has ${locale}.`, { locale });
      }
      // Create the files first, so the reload finds them.
      for (const pattern of patterns) createMessageFile(resolvePattern(root, pattern, locale));
      settings["locales"] = [...locales, locale];
      await writeSettings(projectPath, settings);
      return;
    }
    case "remove_locale": {
      if (!locales.includes(change.locale)) throw new UserError("unknown_locale", `Unknown language: ${change.locale}`, { locale: change.locale });
      if (change.locale === settings["baseLocale"]) {
        throw new UserError("base_locale", "The base language can't be removed.", { locale: change.locale });
      }
      // Settings first, so the reload no longer looks for the files.
      settings["locales"] = locales.filter((l) => l !== change.locale);
      await writeSettings(projectPath, settings);
      if (change.deleteFiles) for (const pattern of patterns) deleteMessageFile(root, pattern, change.locale);
      return;
    }
    case "create_file": {
      if (!patterns.includes(change.pattern)) throw unknownPattern(change.pattern);
      if (!locales.includes(change.locale)) throw new UserError("unknown_locale", `Unknown language: ${change.locale}`, { locale: change.locale });
      const file = resolvePattern(root, change.pattern, change.locale);
      if (fs.existsSync(file)) throw new UserError("file_exists", `${file} already exists.`, { path: file });
      createMessageFile(file);
      return;
    }
  }
}

/** Parses a SetupAction from a request body, or throws bad_request. */
export function parseSetupAction(body: unknown): SetupAction {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (name: string) => {
    const value = b[name];
    if (typeof value !== "string" || value.trim() === "") throw new UserError("bad_request", `Expected a string ${name}.`);
    return value.trim();
  };
  switch (b["action"]) {
    case "add_pattern":
    case "remove_pattern":
      return { action: b["action"], pattern: str("pattern") };
    case "add_locale":
      return { action: "add_locale", locale: str("locale") };
    case "remove_locale":
      return { action: "remove_locale", locale: str("locale"), deleteFiles: b["deleteFiles"] === true };
    case "create_file":
      return { action: "create_file", pattern: str("pattern"), locale: str("locale") };
    default:
      throw new UserError("bad_request", "Unknown action.");
  }
}

/**
 * Checks a pathPattern the way the message-format plugin does: it must contain
 * {locale} and end with .json. Returns it relative to `root`, starting with ./
 * or ../, with forward slashes.
 */
export function normalizePattern(root: string, input: string): string {
  const raw = input.trim().replaceAll("\\", "/").replaceAll("{languageTag}", "{locale}");
  if (!raw.includes("{locale}") || !raw.toLowerCase().endsWith(".json") || raw.split("{locale}").length > 2) {
    throw new UserError("invalid_pattern", `A path pattern needs {locale} once and must end in .json: ${input}`, { pattern: input });
  }
  let relative = path.isAbsolute(raw) ? path.relative(root, raw).replaceAll("\\", "/") : path.posix.normalize(raw);
  if (path.isAbsolute(relative)) return relative; // another drive on Windows
  if (!relative.startsWith("./") && !relative.startsWith("../")) relative = `./${relative}`;
  return relative;
}

function samePattern(root: string, a: string, b: string): boolean {
  return resolvePattern(root, a, "\0") === resolvePattern(root, b, "\0");
}

/** BCP 47 in its canonical case, e.g. "pt-br" → "pt-BR". Throws invalid_locale. */
export function canonicalLocale(input: string): string {
  try {
    const [locale] = Intl.getCanonicalLocales(input.trim().replaceAll("_", "-"));
    if (locale) return locale;
  } catch {
    // fall through
  }
  throw new UserError("invalid_locale", `Not a language code: ${input}`, { locale: input });
}

function linkedFile(root: string, pattern: string, locale: string): LinkedFile {
  const file = resolvePattern(root, pattern, locale);
  const display = path.relative(root, file).split(path.sep).join("/");
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { locale, path: display, exists: false, keys: undefined };
  }
  try {
    return { locale, path: display, exists: true, keys: countMessages(JSON.parse(raw)) };
  } catch {
    return { locale, path: display, exists: true, keys: undefined };
  }
}

/** Messages in a message file: string leaves and variant arrays, not $schema. */
function countMessages(value: unknown): number {
  if (typeof value === "string" || Array.isArray(value)) return 1;
  if (!value || typeof value !== "object") return 0;
  let count = 0;
  for (const [key, child] of Object.entries(value)) if (key !== "$schema") count += countMessages(child);
  return count;
}

function createMessageFile(file: string): void {
  if (fs.existsSync(file)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ $schema: MESSAGE_SCHEMA }, null, 2)}\n`);
}

/**
 * Deletes a language's file for one pattern, and the language's folder if the
 * pattern has one (./locales/{locale}/common.json) and it is left empty.
 */
function deleteMessageFile(root: string, pattern: string, locale: string): void {
  const file = resolvePattern(root, pattern, locale);
  fs.rmSync(file, { force: true });
  const placeholder = pattern.search(/\{(locale|languageTag)\}/);
  const slash = placeholder === -1 ? -1 : pattern.indexOf("/", placeholder);
  if (slash === -1) return;
  const localeDir = resolvePattern(root, pattern.slice(0, slash), locale);
  for (let dir = path.dirname(file); dir.startsWith(localeDir); dir = path.dirname(dir)) {
    try {
      fs.rmdirSync(dir); // only succeeds when empty
    } catch {
      return;
    }
  }
}

function setPatterns(settings: Record<string, unknown>, patterns: string[]): void {
  settings["plugin.inlang.messageFormat"] = {
    ...messageFormat(settings),
    pathPattern: patterns.length === 1 ? patterns[0] : patterns,
  };
}

function requireSettings(projectPath: string): Record<string, unknown> {
  const settings = readSettings(projectPath);
  if (!settings) throw new Error(`Could not read ${path.join(projectPath, "settings.json")}`);
  return settings;
}

function unknownPattern(pattern: string): UserError {
  return new UserError("unknown_pattern", `Not linked: ${pattern}`, { pattern });
}

/** Writes settings.json in its current indentation, then lets the project's Prettier format it. */
async function writeSettings(projectPath: string, settings: Record<string, unknown>): Promise<void> {
  const file = path.join(projectPath, "settings.json");
  const previous = fs.readFileSync(file, "utf8");
  const indent = /^\{\r?\n(\s+)"/.exec(previous)?.[1] ?? "  ";
  fs.writeFileSync(file, `${JSON.stringify(settings, null, indent)}\n`);
  await formatWithProjectPrettier(file);
}

/**
 * Looks below `root` for message files that aren't linked yet: files named
 * after a language (messages/sv.json → ./messages/{locale}.json) and files in
 * folders named after a language (locales/sv/app.json → ./locales/{locale}/app.json).
 */
export function suggest(root: string, projectPath: string, linked: string[], locales: string[]): Suggestion[] {
  const groups = new Map<string, Set<string>>();
  const add = (pattern: string, locale: string) => {
    if (!groups.has(pattern)) groups.set(pattern, new Set());
    groups.get(pattern)!.add(locale);
  };
  const rel = (p: string) => p.split(path.sep).join("/");

  let budget = 20_000; // entries to look at, so a huge tree can't stall the dialog
  const walk = (dir: string, depth: number) => {
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const child of children) {
      if (--budget < 0) return;
      const full = path.join(dir, child.name);
      if (child.isDirectory()) {
        if (depth < 6 && !child.name.startsWith(".") && !SKIP_DIRS.has(child.name) && full !== projectPath && !child.name.endsWith(".inlang")) {
          walk(full, depth + 1);
        }
        continue;
      }
      if (!child.isFile() || !child.name.toLowerCase().endsWith(".json")) continue;
      const name = child.name.slice(0, -".json".length);
      const folder = path.relative(root, dir);
      if (isLanguageCode(name)) add(`./${rel(path.join(folder, "{locale}.json"))}`, name);
      const parentName = path.basename(dir);
      if (dir !== root && isLanguageCode(parentName)) {
        add(`./${rel(path.join(path.dirname(folder), "{locale}", child.name))}`, parentName);
      }
    }
  };
  walk(root, 0);

  const known = new Set(locales.map((l) => l.toLowerCase()));
  return [...groups]
    .map(([pattern, found]) => ({ pattern: pattern.replace(/^\.\/\.\//, "./"), found: [...found].sort() }))
    .filter(({ pattern, found }) => !linked.some((p) => samePattern(root, p, pattern)) && (found.length >= 2 || known.has(found[0]!.toLowerCase())))
    .map((s) => ({ ...s, score: s.found.filter((l) => known.has(l.toLowerCase())).length * 100 + s.found.length }))
    .sort((a, b) => b.score - a.score || a.pattern.localeCompare(b.pattern))
    .slice(0, 12)
    .map(({ pattern, found }) => ({ pattern, found }));
}

const displayNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

/** "sv", "en-US", "pt_BR", "zh-Hant": a code Intl knows as a language. */
export function isLanguageCode(name: string): boolean {
  if (!/^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(name)) return false;
  try {
    const code = name.replaceAll("_", "-");
    const language = code.split("-")[0]!;
    const known = displayNames.of(language);
    return known !== undefined && known !== language;
  } catch {
    return false;
  }
}
