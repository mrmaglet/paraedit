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
};

/** Builds the namespace tree. Leaf keys are not nodes; only namespaces with keys below them are. */
export function buildTree(entries: { key: string; missing: boolean }[]): TreeNode {
  const root: TreeNode = { name: "", path: "", children: [], count: 0, missing: 0 };
  for (const { key, missing } of entries) {
    root.count++;
    if (missing) root.missing++;
    const segments = key.split(".").slice(0, -1);
    let node = root;
    for (const segment of segments) {
      const path = node.path ? `${node.path}.${segment}` : segment;
      let child = node.children.find((c) => c.name === segment);
      if (!child) {
        child = { name: segment, path, children: [], count: 0, missing: 0 };
        node.children.push(child);
      }
      child.count++;
      if (missing) child.missing++;
      node = child;
    }
  }
  const sort = (node: TreeNode) => {
    node.children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    node.children.forEach(sort);
  };
  sort(root);
  return root;
}
