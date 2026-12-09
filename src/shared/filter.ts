import type { Cell, Entry } from "./types.ts";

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

/** True when `key` is `scope` itself or anywhere below it. The empty scope contains everything. */
export function inScope(key: string, scope: string): boolean {
  return scope === "" || key === scope || key.startsWith(`${scope}.`);
}

export type Issues = {
  /** Locales without a message for this key. */
  missing: string[];
  /** Locales whose message is empty. */
  empty: string[];
  /** Locales whose variables differ from the base locale's. */
  mismatch: { locale: string; absent: string[]; extra: string[] }[];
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
  const issues: Issues = { missing: [], empty: [], mismatch: [] };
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
    if (locale !== baseLocale && base && !cellIsEmpty(base)) {
      const diff = variableDiff(base.variables, cell.variables);
      if (diff.absent.length || diff.extra.length) issues.mismatch.push({ locale, ...diff });
    }
  }
  return issues;
}

export function hasMissing(issues: Issues): boolean {
  return issues.missing.length > 0 || issues.empty.length > 0;
}

/**
 * Search: whitespace-separated terms, all of which must match (case-insensitive).
 * - A term with a dot is a key path and matches whole key segments from their
 *   start: "exempel.admin" matches "exempel.admin.users.title" and
 *   "x.exempel.admin.y", not "myexempel.admin". End it with a dot
 *   ("exempel.admin.") to only get keys below that namespace.
 * - Other terms match anywhere in the key or in the text of a searched locale.
 */
export function matchesQuery(entry: Entry, query: string, locales: string[]): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const key = entry.key.toLowerCase();
  let texts: string[] | undefined;
  return terms.every((term) => {
    if (term.includes(".")) return `.${key}`.includes(term.startsWith(".") ? term : `.${term}`);
    if (key.includes(term)) return true;
    texts ??= locales.flatMap((locale) => {
      const cell = entry.cells[locale];
      if (!cell) return [];
      return cell.variants ? cell.variants.map((v) => v.text.toLowerCase()) : [cell.text.toLowerCase()];
    });
    return texts.some((text) => text.includes(term));
  });
}

export type TreeNode = {
  name: string;
  /** Full namespace path, e.g. "exempel.admin". */
  path: string;
  children: TreeNode[];
  /** Number of keys at or below this node. */
  count: number;
  /** Number of keys at or below this node with missing/empty translations. */
  missing: number;
  /** Per locale: keys at or below this node with no message, and with an empty one. */
  gaps: Record<string, { missing: number; empty: number }>;
};

/** Builds the namespace tree. Leaf keys are not nodes; only namespaces with keys below them are. */
export function buildTree(entries: { key: string; missing: string[]; empty: string[] }[]): TreeNode {
  const node = (name: string, path: string): TreeNode => ({ name, path, children: [], count: 0, missing: 0, gaps: {} });
  const root = node("", "");
  const count = (target: TreeNode, missing: string[], empty: string[]) => {
    target.count++;
    if (missing.length || empty.length) target.missing++;
    for (const locale of missing) (target.gaps[locale] ??= { missing: 0, empty: 0 }).missing++;
    for (const locale of empty) (target.gaps[locale] ??= { missing: 0, empty: 0 }).empty++;
  };
  const index = new Map<string, TreeNode>();
  for (const { key, missing, empty } of entries) {
    count(root, missing, empty);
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
      count(child, missing, empty);
      current = child;
    }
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
    const value = cell.variants ? (cell.variants[0]?.text ?? "") : cell.text;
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
