/**
 * Checks message files as they are on disk, for what Paraglide JS and the
 * inlang message-format plugin would trip over, or quietly get wrong:
 *
 * - JSON that doesn't parse (with line, column and a reason), values that
 *   aren't messages, keys written twice.
 * - Message text the plugin reads leniently but means something else:
 *   an unclosed `{` (kept as text), `{two words}` (a variable nobody passes),
 *   `{}`, `{{name}}` and ICU `{n, plural, …}` from other libraries.
 * - Variants and variables: declarations and matches that don't parse,
 *   inputs and derived variables nothing uses any more, in any language: the
 *   plugin joins a key's declarations from every file and writes them all back
 *   to each.
 *
 * What the editor already shows per message is left to it: missing and empty
 * texts, variables that differ from the base language, and Paraglide's
 * warnings (no fallback, plural gaps, unknown formatters…).
 *
 * Pure: the server reads the files and passes their contents in.
 */

import type { Declaration, Variant } from "./types.ts";
import { parseJson, positionOf, type JsonNode, type JsonSyntaxReason } from "./json.ts";
import { patternVariables, tokenize, type Markup } from "./text.ts";

export type CheckSeverity = "error" | "warning" | "info";

export type CheckCode =
  // Files
  | "json_syntax"
  | "not_object"
  | "settings_syntax"
  | "settings_base_locale"
  | "load_error"
  // Structure
  | "duplicate_key"
  | "invalid_value"
  | "array_value"
  | "extra_items"
  | "no_variants"
  | "invalid_declaration"
  | "invalid_match"
  | "match_not_selector"
  // Text
  | "unclosed"
  | "unopened"
  | "invalid_variable"
  | "invalid_expression"
  | "invalid_markup"
  | "empty_placeholder"
  | "double_braces"
  | "icu_syntax"
  | "unbalanced_markup"
  | "encoding"
  // Variables
  | "unused_input"
  | "unused_local";

export type CheckIssue = {
  severity: CheckSeverity;
  code: CheckCode;
  /** Relative to the project's parent directory; "" for the project as a whole. */
  file: string;
  locale?: string;
  key?: string;
  /** A variant's match, e.g. "countPlural=one". */
  variant?: string;
  line?: number;
  column?: number;
  /** The file's line there, as it is written. */
  source?: string;
  /** The offending piece, e.g. "{två ord}". */
  excerpt?: string;
  params?: Record<string, string>;
};

export type CheckedFile = {
  file: string;
  locale: string;
  pattern: string;
  exists: boolean;
  /** False when the file isn't valid JSON (or not an object of messages). */
  valid: boolean;
  /** Messages found; 0 when the file couldn't be read. */
  keys: number;
};

export type CheckReport = {
  /** Absolute path to the project.inlang directory. */
  projectPath: string;
  /** ISO time of the check. */
  checkedAt: string;
  /** The catalog revision the check ran at. */
  revision: number;
  baseLocale: string;
  locales: string[];
  files: CheckedFile[];
  issues: CheckIssue[];
};

export type CheckFile = { file: string; locale: string; pattern: string; content: string | null };

export type CheckInput = {
  baseLocale: string;
  locales: string[];
  files: CheckFile[];
  settings?: { file: string; content: string | null };
  /** Errors the inlang SDK reported while loading. */
  loadErrors?: string[];
};

export const SEVERITY_OF: Record<CheckCode, CheckSeverity> = {
  json_syntax: "error",
  not_object: "error",
  settings_syntax: "error",
  settings_base_locale: "error",
  load_error: "error",
  duplicate_key: "warning",
  invalid_value: "error",
  array_value: "info",
  extra_items: "warning",
  no_variants: "error",
  invalid_declaration: "error",
  invalid_match: "warning",
  match_not_selector: "warning",
  unclosed: "error",
  unopened: "error",
  invalid_variable: "error",
  invalid_expression: "error",
  invalid_markup: "error",
  empty_placeholder: "error",
  double_braces: "error",
  icu_syntax: "error",
  unbalanced_markup: "warning",
  encoding: "warning",
  unused_input: "warning",
  unused_local: "warning",
};

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** A message as read from a file. */
type Found = {
  key: string;
  /** Where the property's name starts. */
  at: number;
  /** Plain text, or the cases of a message with variants. */
  selectors: string[];
  variants: (Variant & { node: JsonNode & { type: "string" } })[];
  declarations: Declaration[];
  complex: boolean;
  /** A declaration couldn't be read, so which variables are used can't be told. */
  unreadable?: boolean;
};

export function checkProject(input: CheckInput): Omit<CheckReport, "projectPath" | "checkedAt" | "revision"> {
  const issues: CheckIssue[] = [];
  const files: CheckedFile[] = [];

  for (const error of input.loadErrors ?? []) issues.push(issue("load_error", { file: "", params: { detail: error } }));

  if (input.settings) {
    const { file, content } = input.settings;
    if (content !== null) {
      const parsed = parseJson(content);
      if (!parsed.ok) {
        issues.push({ ...issue("settings_syntax", { file, params: { reason: parsed.error.reason } }), ...where(content, parsed.error.at), ...found(parsed.error.found) });
      } else if (!input.locales.includes(input.baseLocale)) {
        issues.push(issue("settings_base_locale", { file, params: { locale: input.baseLocale } }));
      }
    }
  }

  const read: Read[] = [];
  for (const file of input.files) {
    // A file that isn't there shows in the list of files; the editor shows its texts as missing.
    const result = file.content === null ? undefined : readFile(file, file.content, issues);
    files.push({ file: file.file, locale: file.locale, pattern: file.pattern, exists: file.content !== null, valid: result !== undefined, keys: result?.size ?? 0 });
    if (result) read.push({ file, content: file.content!, messages: result });
  }
  // A file that can't be read may use any variable: nothing is called unused until it can.
  if (files.every((f) => !f.exists || f.valid)) checkUnused(read, input.baseLocale, issues);

  return { baseLocale: input.baseLocale, locales: input.locales, files, issues: sortIssues(issues) };
}

function issue(code: CheckCode, rest: Omit<CheckIssue, "code" | "severity">): CheckIssue {
  return { severity: SEVERITY_OF[code], code, ...rest };
}

/** Line, column and the line itself at an offset. */
function where(content: string, offset: number): Pick<CheckIssue, "line" | "column" | "source"> {
  const { line, column } = positionOf(content, offset);
  const text = content.split(/\r?\n/)[line - 1] ?? "";
  return { line, column, source: text.length > 300 ? `${text.slice(0, 300)}…` : text };
}

function found(character: string | undefined): Pick<CheckIssue, "excerpt"> {
  return character === undefined ? {} : { excerpt: JSON.stringify(character) };
}

// ---------------------------------------------------------------------------
// One file

/** The messages of a file by key; undefined if it can't be read as messages. */
function readFile(file: CheckFile, content: string, issues: CheckIssue[]): Map<string, Found> | undefined {
  const base = { file: file.file, locale: file.locale };
  const parsed = parseJson(content);
  if (!parsed.ok) {
    const reason: JsonSyntaxReason = parsed.error.reason;
    issues.push({ ...issue("json_syntax", { ...base, params: { reason } }), ...where(content, parsed.error.at), ...found(parsed.error.found) });
    return undefined;
  }
  if (parsed.value.type !== "object") {
    issues.push({ ...issue("not_object", base), ...where(content, parsed.value.start) });
    return undefined;
  }

  const messages = new Map<string, Found>();
  const at = (offset: number) => where(content, offset);
  const report = (code: CheckCode, offset: number, rest: Partial<CheckIssue> = {}) => issues.push({ ...issue(code, { ...base, ...rest }), ...at(offset) });

  /** Names written twice in one object: JSON.parse keeps the last. */
  const duplicates = (node: JsonNode & { type: "object" }, path: string) => {
    const seen = new Set<string>();
    for (const p of node.properties) {
      if (seen.has(p.key)) report("duplicate_key", p.keyAt, { key: path ? `${path}.${p.key}` : p.key, params: { name: p.key } });
      seen.add(p.key);
    }
  };
  duplicates(parsed.value, "");

  const add = (key: string, keyAt: number, message: Omit<Found, "key" | "at">) => {
    if (messages.has(key)) report("duplicate_key", keyAt, { key, params: { name: key } });
    messages.set(key, { key, at: keyAt, ...message });
  };

  const visit = (key: string, keyAt: number, node: JsonNode) => {
    if (node.type === "string") {
      add(key, keyAt, { selectors: [], variants: [{ match: {}, text: node.value, node }], declarations: [], complex: false });
    } else if (node.type === "object" && node.properties.length > 0) {
      duplicates(node, key);
      for (const p of lastOfEach(node.properties)) visit(`${key}.${p.key}`, p.keyAt, p.value);
    } else if (node.type === "array" && node.items.length > 0 && isComplex(node.items[0]!)) {
      const message = readComplex(key, keyAt, node, report);
      if (message) add(key, keyAt, message);
    } else if (node.type === "array" && node.items.length > 0) {
      // The plugin reads a list of texts as key.0, key.1, …
      report("array_value", keyAt, { key });
      node.items.forEach((item, i) => {
        if (item.type !== "null") visit(`${key}.${i}`, item.start, item);
      });
    } else {
      report("invalid_value", node.start, { key, params: { type: describeValue(node) } });
    }
  };
  for (const p of lastOfEach(parsed.value.properties)) {
    if (p.key === "$schema") continue;
    visit(p.key, p.keyAt, p.value);
  }

  for (const message of messages.values()) checkMessage(message, content, base, issues);
  return messages;
}

/** The properties JSON.parse keeps: the last of each name. */
function lastOfEach<T extends { key: string }>(properties: T[]): T[] {
  return properties.filter((p, i) => !properties.slice(i + 1).some((later) => later.key === p.key));
}

function describeValue(node: JsonNode): string {
  if (node.type === "object") return "{}";
  if (node.type === "array") return "[]";
  return node.type === "null" ? "null" : String(node.value);
}

/** An array whose first item is an object with declarations, selectors or match, as the plugin decides. */
function isComplex(node: JsonNode): boolean {
  if (node.type !== "object") return false;
  const prop = (name: string) => node.properties.find((p) => p.key === name)?.value;
  const match = prop("match");
  const declarations = prop("declarations");
  const selectors = prop("selectors");
  if (!match && !declarations && !selectors) return false;
  return (!match || match.type === "object") && (!declarations || declarations.type === "array") && (!selectors || selectors.type === "array");
}

type Report = (code: CheckCode, offset: number, rest?: Partial<CheckIssue>) => void;

function readComplex(key: string, keyAt: number, node: JsonNode & { type: "array" }, report: Report): Omit<Found, "key" | "at"> | undefined {
  const first = node.items[0] as JsonNode & { type: "object" };
  if (node.items.length > 1) report("extra_items", node.items[1]!.start, { key, params: { count: String(node.items.length - 1) } });
  const prop = (name: string) => first.properties.find((p) => p.key === name)?.value;

  const declarations: Declaration[] = [];
  let unreadable = false;
  const declarationsNode = prop("declarations");
  if (declarationsNode?.type === "array") {
    for (const item of declarationsNode.items) {
      const parsed = item.type === "string" ? parseDeclaration(item.value) : undefined;
      if (!parsed) {
        report("invalid_declaration", item.start, { key, excerpt: item.type === "string" ? item.value : describeValue(item) });
        unreadable = true;
        continue;
      }
      if (!declarations.some((d) => d.name === parsed.name)) declarations.push(parsed);
    }
  }

  const selectors: string[] = [];
  const selectorsNode = prop("selectors");
  if (selectorsNode?.type === "array") {
    for (const item of selectorsNode.items) {
      if (item.type === "string" && NAME.test(item.value)) selectors.push(item.value);
      else report("invalid_declaration", item.start, { key, excerpt: item.type === "string" ? item.value : describeValue(item) });
    }
  }

  const variants: Found["variants"] = [];
  const matchNode = prop("match");
  const entries: { name: string; at: number; value: JsonNode }[] = [];
  const flatten = (name: string, at: number, value: JsonNode) => {
    if (value.type === "object" && value.properties.length > 0) value.properties.forEach((p) => flatten(`${name}.${p.key}`, p.keyAt, p.value));
    else entries.push({ name, at, value });
  };
  if (matchNode?.type === "object") matchNode.properties.forEach((p) => flatten(p.key, p.keyAt, p.value));
  if (entries.length === 0) {
    report("no_variants", first.start, { key });
    return undefined;
  }
  // Without listed selectors, the plugin takes them from the matches.
  const listed = selectorsNode?.type === "array";
  for (const entry of entries) {
    if (entry.value.type !== "string") {
      report("invalid_value", entry.value.start, { key, variant: entry.name, params: { type: describeValue(entry.value) } });
      continue;
    }
    const match: Record<string, string> = {};
    let broken = false;
    for (const part of entry.name.split(",")) {
      const [name, value, ...rest] = part.split("=").map((s) => s.trim());
      if (!name || !value || rest.length) {
        report("invalid_match", entry.at, { key, variant: entry.name, excerpt: part.trim() });
        broken = true;
        continue;
      }
      if (listed && !selectors.includes(name)) {
        report("match_not_selector", entry.at, { key, variant: entry.name, params: { name } });
        if (value === "*") continue;
      }
      if (!selectors.includes(name)) selectors.push(name);
      match[name] = value;
    }
    // A case with a broken match is reported once; checking it further only repeats that.
    if (!broken) variants.push({ match, text: entry.value.value, node: entry.value });
  }
  if (variants.length === 0) return undefined;
  return { selectors, variants, declarations, complex: true, unreadable };
}

/** A declaration as the plugin reads it: "input count", "local countPlural = count: plural type=ordinal". */
export function parseDeclaration(value: string): Declaration | undefined {
  if (value.startsWith("input")) {
    const name = value.slice(6).trim();
    return /^input\s/.test(value) && NAME.test(name) ? { type: "input-variable", name } : undefined;
  }
  const match = /^local\s+([^\s=:]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s=:"]+))\s*(?::\s*([^\s=:]+)(.*))?$/.exec(value);
  if (!match) return undefined;
  const [, name, literal, ref, fn, rest] = match;
  if (!name || !NAME.test(name) || (ref !== undefined && !NAME.test(ref))) return undefined;
  const options = [...(rest ?? "").matchAll(/(\w+)\s*=\s*(\S+)/g)].map(([, n, v]) => ({
    name: n!,
    value: v!.startsWith("$") && v!.length > 1 ? { type: "variable-reference" as const, name: v!.slice(1) } : { type: "literal" as const, value: v! },
  }));
  if ((rest ?? "").trim() && options.length === 0) return undefined;
  return {
    type: "local-variable",
    name,
    value: {
      type: "expression",
      arg: literal !== undefined ? { type: "literal", value: literal.replace(/\\(.)/g, "$1") } : { type: "variable-reference", name: ref! },
      ...(fn ? { annotation: { type: "function-reference", name: fn.trim(), options } } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// One message

const ICU = /\{\s*[\p{L}_][\p{L}\p{N}_]*\s*,\s*(?:plural|select|selectordinal|number|date|time)\b/u;
const DOUBLE = /\{\{\s*[^{}]*\}\}/;
// UTF-8 read as Latin-1 (Ã¥ for å), or characters lost on the way (�).
const MOJIBAKE = /�|Ã[\u0080-¿]|â€[\u0080-¿‘-„™]/;

function checkMessage(message: Found, content: string, base: { file: string; locale: string }, issues: CheckIssue[]): void {
  const { key } = message;
  const variantName = (v: Variant) => (message.complex ? Object.entries(v.match).map(([s, value]) => `${s}=${value}`).join(", ") : undefined);
  for (const v of message.variants) {
    const variant = variantName(v);
    /** An issue at a place in the text, mapped to its place in the file. */
    const push = (code: CheckCode, index: number, rest: Partial<CheckIssue> = {}) =>
      issues.push({ ...issue(code, { ...base, key, ...(variant ? { variant } : {}), ...rest }), ...where(content, fileOffset(content, v.node, index)) });
    const text = v.text;
    // An empty text is the editor's to show.
    if (text.trim() === "") continue;
    const icu = ICU.exec(text);
    const double = DOUBLE.exec(text);
    if (icu) push("icu_syntax", icu.index, { excerpt: text.slice(icu.index, icu.index + 40) });
    else if (double) push("double_braces", double.index, { excerpt: double[0], params: { name: double[0].replace(/[{}\s]/g, "") } });
    else {
      const stack: { name: string; start: number }[] = [];
      for (const t of tokenize(text)) {
        if (t.kind === "error") {
          if (/^\{\s*\}$/.test(t.raw)) push("empty_placeholder", t.start, { excerpt: t.raw });
          else push(t.code, t.start, { excerpt: t.raw.length > 60 ? `${t.raw.slice(0, 60)}…` : t.raw });
        } else if (t.kind === "markup") {
          const node: Markup = t.node;
          if (node.type === "markup-start") stack.push({ name: node.name, start: t.start });
          else if (node.type === "markup-end") {
            if (stack.at(-1)?.name === node.name) stack.pop();
            else push("unbalanced_markup", t.start, { excerpt: t.raw, params: { name: node.name } });
          }
        }
      }
      for (const open of stack) push("unbalanced_markup", open.start, { excerpt: `{#${open.name}}`, params: { name: open.name } });
    }
    const mojibake = MOJIBAKE.exec(text);
    if (mojibake) push("encoding", mojibake.index, { excerpt: text.slice(Math.max(0, mojibake.index - 10), mojibake.index + 12) });
  }

}

// ---------------------------------------------------------------------------
// Variables across languages

type Read = { file: CheckFile; content: string; messages: Map<string, Found> };

/**
 * Declarations no language of the key uses. The plugin joins them from every
 * file, so one is unused only when every language's message leaves it out; it
 * is reported once, in the base language's file if that declares it.
 */
function checkUnused(read: Read[], baseLocale: string, issues: CheckIssue[]): void {
  const byKey = new Map<string, { read: Read; message: Found }[]>();
  for (const r of read) {
    for (const message of r.messages.values()) {
      const list = byKey.get(message.key) ?? [];
      list.push({ read: r, message });
      byKey.set(message.key, list);
    }
  }
  for (const [key, found] of byKey) {
    // A declaration that couldn't be read may be the one that uses a variable.
    if (found.some(({ message }) => message.unreadable)) continue;
    const declarations: Declaration[] = [];
    for (const { message } of found) for (const d of message.declarations) if (!declarations.some((e) => e.name === d.name)) declarations.push(d);
    const used = usedNames(found.map(({ message }) => message), declarations);
    for (const d of declarations) {
      if (used.has(d.name)) continue;
      const declaring = found.filter(({ message }) => message.declarations.some((e) => e.name === d.name));
      const at = declaring.find(({ read: r }) => r.file.locale === baseLocale) ?? declaring[0]!;
      const { file, content } = at.read;
      issues.push({
        ...issue(d.type === "input-variable" ? "unused_input" : "unused_local", { file: file.file, locale: file.locale, key, params: { name: d.name } }),
        ...where(content, at.message.at),
      });
    }
  }
}

/** Every variable the messages reach: from their selectors and texts, through derived variables. */
function usedNames(messages: Found[], declarations: Declaration[]): Set<string> {
  const used = new Set<string>();
  const visit = (name: string) => {
    if (used.has(name)) return;
    used.add(name);
    const local = declarations.find((d) => d.name === name && d.type === "local-variable");
    if (local?.type !== "local-variable") return;
    if (local.value.arg.type === "variable-reference") visit(local.value.arg.name);
    for (const o of local.value.annotation?.options ?? []) if (o.value.type === "variable-reference") visit(o.value.name);
  };
  for (const message of messages) {
    message.selectors.forEach(visit);
    for (const v of message.variants) {
      for (const t of tokenize(v.text)) if (t.kind === "expression" || t.kind === "markup") patternVariables([t.node]).forEach(visit);
    }
  }
  return used;
}

/** Where a character of a string's value is in the file, counting the escapes it is written with. */
function fileOffset(content: string, node: JsonNode & { type: "string" }, index: number): number {
  // Both count UTF-16 code units: a plain one is itself, an escape is one decoded unit.
  let raw = node.start + 1;
  for (let decoded = 0; decoded < index && raw < node.end - 1; decoded++) {
    raw += content[raw] !== "\\" ? 1 : content[raw + 1] === "u" ? 6 : 2;
  }
  return raw;
}

const RANK: Record<CheckSeverity, number> = { error: 0, warning: 1, info: 2 };

function sortIssues(issues: CheckIssue[]): CheckIssue[] {
  return issues.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER) ||
      (a.column ?? 0) - (b.column ?? 0) ||
      RANK[a.severity] - RANK[b.severity] ||
      (a.key ?? "").localeCompare(b.key ?? ""),
  );
}
