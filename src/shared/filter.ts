import type { Cell, Entry } from "./types.ts";
import { messageProblems, type MessageProblem } from "./message.ts";

/**
 * Sorts keys segment by segment, with a namespace's own keys before its
 * sub-namespaces, so every namespace's direct keys are contiguous:
 * "a.x", "a.z", "a.b.c", "b".
 */
export function compareKeys(a: string, b: string): number {
  const as = a.split(".");
  const bs = b.split(".");
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    const x = as[i]!;
    const y = bs[i]!;
    if (x !== y) {
      const aLeaf = i === as.length - 1;
      const bLeaf = i === bs.length - 1;
      if (aLeaf !== bLeaf) return aLeaf ? -1 : 1;
      return x < y ? -1 : 1;
    }
  }
  return as.length - bs.length;
}

/** Parent namespace of a key: "a.b.c" → "a.b", "flat" → "". */
export function parentOf(key: string): string {
  const i = key.lastIndexOf(".");
  return i === -1 ? "" : key.slice(0, i);
}

export function lastSegment(key: string): string {
  return key.slice(key.lastIndexOf(".") + 1);
}

/**
 * True when `key` is `scope` itself or anywhere below it; with `recursive`
 * off, only when it is directly in it. The empty scope contains everything.
 */
export function inScope(key: string, scope: string, recursive = true): boolean {
  if (scope === "") return true;
  if (!recursive) return parentOf(key) === scope;
  return key === scope || key.startsWith(`${scope}.`);
}

export type Issues = {
  /** Locales without a message for this key. */
  missing: string[];
  /** Locales whose message is empty. */
  empty: string[];
  /** Locales whose variables differ from the base locale's. */
  mismatch: { locale: string; absent: string[]; extra: string[] }[];
  /** Locales whose message has a structural problem: no fallback, plural forms the language needs, unknown formatters… */
  problems: { locale: string; problems: MessageProblem[] }[];
};

export function cellIsEmpty(cell: Cell): boolean {
  return cell.variants ? cell.variants.every((v) => v.text.trim() === "") : cell.text.trim() === "";
}

export function variableDiff(base: string[], other: string[]): { absent: string[]; extra: string[] } {
  return {
    absent: base.filter((v) => !other.includes(v)),
    extra: other.filter((v) => !base.includes(v)),
  };
}

export function entryIssues(entry: Entry, locales: string[], baseLocale: string): Issues {
  const issues: Issues = { missing: [], empty: [], mismatch: [], problems: [] };
  const base = entry.cells[baseLocale];
  for (const locale of locales) {
    const cell = entry.cells[locale];
    if (!cell) {
      issues.missing.push(locale);
      continue;
    }
    if (cellIsEmpty(cell)) {
      issues.empty.push(locale);
      continue;
    }
    // A message with variants is only translated when every case is.
    if (cell.variants?.some((v) => v.text.trim() === "")) issues.empty.push(locale);
    const problems = messageProblems(cell, entry.declarations ?? [], locale);
    if (problems.length) issues.problems.push({ locale, problems });
    if (locale !== baseLocale && base && !cellIsEmpty(base)) {
      const diff = variableDiff(base.variables, cell.variables);
      if (diff.absent.length || diff.extra.length) issues.mismatch.push({ locale, ...diff });
    }
  }
  return issues;
}

/** Locales with a warning of any kind: other variables than the base language, or a structural problem. */
export function warningLocales(issues: Issues): string[] {
  return [...new Set([...issues.mismatch.map((m) => m.locale), ...issues.problems.map((p) => p.locale)])];
}

export function hasWarnings(issues: Issues): boolean {
  return issues.mismatch.length > 0 || issues.problems.length > 0;
}

export function hasMissing(issues: Issues): boolean {
  return issues.missing.length > 0 || issues.empty.length > 0;
}

export type Term = { negate: boolean } & (
  | { kind: "path"; value: string }
  | { kind: "text"; value: string }
  | { kind: "key"; value: string }
  | { kind: "locale"; locale: string; value: string }
  | { kind: "gap" }
);

/**
 * Parses a search query: whitespace-separated terms, all of which must match
 * (case-insensitive).
 * - `exempel.admin` (has a dot): a key path; matches whole key segments from
 *   their start: "exempel.admin.users.title" and "x.exempel.admin.y", not
 *   "myexempel.admin". End it with a dot ("exempel.admin.") to only get keys
 *   below that namespace.
 * - `word`: anywhere in the key or in the text of a searched locale.
 * - `key:word`: in the key only.
 * - `sv:word`: in the Swedish text only (any locale in `knownLocales`, shown or not).
 * - `sv:!`: Swedish is missing or empty; `!` alone: some searched locale is.
 * - `-term`: the term must not match. `"two words"` is one term.
 * A prefix still being typed (`sv:`) matches everything.
 */
export function parseQuery(query: string, knownLocales: string[]): Term[] {
  const known = new Set(knownLocales.map((l) => l.toLowerCase()));
  const terms: Term[] = [];
  const re = /(-?)(?:([\w-]+):)?(?:"([^"]*)"?|(\S*))/g;
  const source = query.toLowerCase();
  for (let match = re.exec(source); match; match = re.exec(source)) {
    if (match[0] === "") {
      re.lastIndex++;
      continue;
    }
    let [, minus, prefix, quoted, bare] = match as unknown as [string, string, string?, string?, string?];
    // "-" on its own is text, not a negation of nothing.
    if (minus && !prefix && !quoted && !bare) {
      terms.push({ kind: "text", value: "-", negate: false });
      continue;
    }
    const negate = minus === "-";
    // An unknown prefix ("http:") is part of the text.
    if (prefix && prefix !== "key" && !known.has(prefix)) {
      bare = `${prefix}:${quoted ?? bare ?? ""}`;
      quoted = undefined;
      prefix = undefined;
    }
    const value = quoted ?? bare ?? "";
    if (value === "") continue;
    if (prefix === "key") terms.push({ kind: "key", value, negate });
    else if (prefix) terms.push({ kind: "locale", locale: prefix, value, negate });
    else if (value === "!" && quoted === undefined) terms.push({ kind: "gap", negate });
    else if (quoted === undefined && value.includes(".")) terms.push({ kind: "path", value, negate });
    else terms.push({ kind: "text", value, negate });
  }
  return terms;
}

function cellTexts(entry: Entry, locale: string): string[] | undefined {
  const cell = entry.cells[locale];
  if (!cell) return undefined;
  return cell.variants ? cell.variants.map((v) => v.text.toLowerCase()) : [cell.text.toLowerCase()];
}

/** Locale codes as given (any case) by their lower-case form. */
function localeLookup(entry: Entry): Map<string, string> {
  return new Map(Object.keys(entry.cells).map((l) => [l.toLowerCase(), l]));
}

/** A column filter: "key", or a locale code. */
export type FilterColumn = string;

/**
 * Narrows plain terms to one column: in the key column words match the key;
 * in a locale column words (dotted ones too: "e.g.") match that locale's text
 * and `!` means that locale is missing or empty. Prefixed terms are kept.
 */
export function columnTerms(terms: Term[], column: FilterColumn): Term[] {
  if (column === "key") return terms.map((t) => (t.kind === "text" ? { ...t, kind: "key" } : t));
  const locale = column.toLowerCase();
  return terms.map((t) => {
    if (t.kind === "text" || t.kind === "path") return { kind: "locale", locale, value: t.value, negate: t.negate };
    if (t.kind === "gap") return { kind: "locale", locale, value: "!", negate: t.negate };
    return t;
  });
}

/**
 * Compiles a query (see parseQuery) into a matcher. `locales` are the
 * locales plain terms search; `knownLocales` those a `sv:` prefix may name.
 * With `column`, plain terms search that column only (see columnTerms).
 */
export function compileQuery(
  query: string,
  locales: string[],
  knownLocales: string[] = locales,
  column?: FilterColumn,
): (entry: Entry) => boolean {
  const parsed = parseQuery(query, knownLocales);
  const terms = column === undefined ? parsed : columnTerms(parsed, column);
  if (terms.length === 0) return () => true;
  return (entry) => {
    const key = entry.key.toLowerCase();
    let texts: string[] | undefined;
    let lookup: Map<string, string> | undefined;
    const test = (term: Term): boolean => {
      switch (term.kind) {
        case "path":
          return `.${key}`.includes(term.value.startsWith(".") ? term.value : `.${term.value}`);
        case "key":
          return key.includes(term.value);
        case "gap":
          return locales.some((l) => !entry.cells[l] || cellIsEmpty(entry.cells[l]));
        case "locale": {
          lookup ??= localeLookup(entry);
          const locale = lookup.get(term.locale);
          const cell = locale === undefined ? undefined : entry.cells[locale];
          if (term.value === "!") return !cell || cellIsEmpty(cell);
          return (locale !== undefined && cellTexts(entry, locale)?.some((t) => t.includes(term.value))) ?? false;
        }
        case "text":
          if (key.includes(term.value)) return true;
          texts ??= locales.flatMap((l) => cellTexts(entry, l) ?? []);
          return texts.some((t) => t.includes(term.value));
      }
    };
    return terms.every((term) => test(term) !== term.negate);
  };
}

/** One-off form of compileQuery. */
export function matchesQuery(entry: Entry, query: string, locales: string[], knownLocales: string[] = locales): boolean {
  return compileQuery(query, locales, knownLocales)(entry);
}

export type Group<T> = { path: string; items: T[] };

/** Splits items into runs of the same parent namespace, in the order they come. */
export function groupByParent<T extends { entry: Entry }>(items: T[]): Group<T>[] {
  const groups: Group<T>[] = [];
  let current: Group<T> | undefined;
  for (const item of items) {
    const path = parentOf(item.entry.key);
    if (!current || current.path !== path) {
      current = { path, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }
  return groups;
}

export type TreeNode = {
  name: string;
  /** Full namespace path, e.g. "exempel.admin". */
  path: string;
  children: TreeNode[];
  /** Number of keys at or below this node. */
  count: number;
  /** Number of keys directly in this node, not in its sub-namespaces. */
  direct: number;
  /** Number of keys at or below this node with missing/empty translations. */
  missing: number;
  /** Per locale: keys at or below this node with no message, and with an empty one. */
  gaps: Record<string, { missing: number; empty: number }>;
  /** Number of keys at or below this node whose variables differ from the base locale's in some locale. */
  warnings: number;
  /** Per locale: keys at or below this node whose variables differ from the base locale's. */
  mismatches: Record<string, number>;
};

/** Builds the namespace tree. Leaf keys are not nodes; only namespaces with keys below them are. */
export function buildTree(entries: { key: string; missing: string[]; empty: string[]; mismatch?: string[] }[]): TreeNode {
  const node = (name: string, path: string): TreeNode => ({
    name,
    path,
    children: [],
    count: 0,
    direct: 0,
    missing: 0,
    gaps: {},
    warnings: 0,
    mismatches: {},
  });
  const root = node("", "");
  const count = (target: TreeNode, missing: string[], empty: string[], mismatch: string[]) => {
    target.count++;
    if (missing.length || empty.length) target.missing++;
    for (const locale of missing) (target.gaps[locale] ??= { missing: 0, empty: 0 }).missing++;
    for (const locale of empty) (target.gaps[locale] ??= { missing: 0, empty: 0 }).empty++;
    if (mismatch.length) target.warnings++;
    for (const locale of mismatch) target.mismatches[locale] = (target.mismatches[locale] ?? 0) + 1;
  };
  const index = new Map<string, TreeNode>();
  for (const { key, missing, empty, mismatch = [] } of entries) {
    count(root, missing, empty, mismatch);
    const segments = key.split(".").slice(0, -1);
    let current = root;
    for (const segment of segments) {
      const path = current.path ? `${current.path}.${segment}` : segment;
      let child = index.get(path);
      if (!child) {
        child = node(segment, path);
        index.set(path, child);
        current.children.push(child);
      }
      count(child, missing, empty, mismatch);
      current = child;
    }
    current.direct++;
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

/**
 * Keeps the namespaces whose name contains `text` (case-insensitive), with
 * their whole subtree, and the ancestors that lead to them. `expand` lists
 * the ancestors, which should be shown open.
 */
export function filterTree(tree: TreeNode, text: string): { tree: TreeNode; expand: Set<string> } {
  const needle = text.trim().toLowerCase();
  const expand = new Set<string>();
  if (!needle) return { tree, expand };
  const visit = (node: TreeNode): TreeNode | undefined => {
    if (node.path && node.name.toLowerCase().includes(needle)) return node;
    const children = node.children.map(visit).filter((c): c is TreeNode => c !== undefined);
    if (children.length === 0) return undefined;
    if (node.path) expand.add(node.path);
    return { ...node, children };
  };
  return { tree: visit(tree) ?? { ...tree, children: [] }, expand };
}

export type SortColumn = "key" | `locale:${string}`;
export type Sort = { column: SortColumn; dir: "asc" | "desc" };

/**
 * Sorts by key (namespace order, as in the files) or by one locale's text.
 * Rows without text for that locale come last in both directions.
 */
export function sortEntries<T extends { entry: Entry }>(items: T[], sort: Sort | undefined): T[] {
  if (!sort) return items;
  const sign = sort.dir === "asc" ? 1 : -1;
  if (sort.column === "key") return sort.dir === "asc" ? items : [...items].sort((a, b) => -compareKeys(a.entry.key, b.entry.key));
  const locale = sort.column.slice("locale:".length);
  const collator = new Intl.Collator(safeLocale(locale), { sensitivity: "base", numeric: true });
  const text = (entry: Entry) => {
    const cell = entry.cells[locale];
    if (!cell) return undefined;
    // With variants: the fallback's text (the message's "normal" sentence), which every message has.
    const value = cell.text;
    return value.trim() === "" ? undefined : value;
  };
  return items
    .map((item) => ({ item, text: text(item.entry) }))
    .sort((a, b) => {
      if (a.text === undefined || b.text === undefined) {
        if (a.text === b.text) return compareKeys(a.item.entry.key, b.item.entry.key);
        return a.text === undefined ? 1 : -1;
      }
      return sign * collator.compare(a.text, b.text) || compareKeys(a.item.entry.key, b.item.entry.key);
    })
    .map(({ item }) => item);
}

function safeLocale(locale: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(locale)[0];
  } catch {
    return undefined;
  }
}
