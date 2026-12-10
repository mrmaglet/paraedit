import { useCallback, useEffect, useRef, useState } from "react";
import type { Sort } from "../shared/filter.ts";

export type Filter = "all" | "missing" | "warnings";

export type RecordSort = "custom" | "asc" | "desc";

export type GroupFilters = Record<string, Record<string, string>>;

/** Sets or (with "") removes one column filter of one group. */
export function withGroupFilter(groups: GroupFilters, path: string, column: string, value: string): GroupFilters {
  const columns = { ...groups[path] };
  if (value) columns[column] = value;
  else delete columns[column];
  const next = { ...groups };
  if (Object.keys(columns).length) next[path] = columns;
  else delete next[path];
  return next;
}

/** The catalog's locales in the chosen column order. */
export function orderLocales(all: string[], order: string[]): string[] {
  const rank = (l: string) => {
    const i = order.indexOf(l);
    return i === -1 ? order.length + all.indexOf(l) : i;
  };
  return [...all].sort((a, b) => rank(a) - rank(b));
}

/** The full order after moving one locale to just before or after another. */
export function moveLocale(ordered: string[], locale: string, target: string, after: boolean): string[] {
  if (locale === target) return ordered;
  const rest = ordered.filter((l) => l !== locale);
  const at = rest.indexOf(target);
  if (at === -1) return ordered;
  rest.splice(after ? at + 1 : at, 0, locale);
  return rest;
}

/** Rows per page; 0 shows them all. */
export const PAGE_SIZES = [0, 1000, 500, 100, 50, 20] as const;

export type ViewState = {
  /** Namespace shown, e.g. "exempel.admin"; "" for all keys. */
  scope: string;
  /** A namespace shows the keys of its sub-namespaces too (false: only the keys directly in it). */
  recursive: boolean;
  query: string;
  filter: Filter;
  /** Locales hidden from the table. */
  hidden: string[];
  /** Column order chosen by dragging; locales not listed follow in catalog order. */
  order: string[];
  /** Undefined: key order, grouped by namespace. */
  sort: Sort | undefined;
  /** Rows per page, one of PAGE_SIZES; 0 shows all. */
  size: number;
  /** 1-based. */
  page: number;
  /** Order of the groups, by namespace path; independent of the row sort. */
  groupSort: "asc" | "desc";
  /** Rows shown under namespace headers (false: one flat list). */
  grouped: boolean;
  /**
   * Filters typed in group header rows: by namespace path ("" is the root),
   * then by column ("key" or a locale code).
   */
  groups: GroupFilters;
  /** Filters typed in the table's filter row, by column ("key" or a locale code); apply to every row. */
  columns: Record<string, string>;
  /** Order of the languages in the record, below the base language; apart from the table's column order. */
  recordOrder: string[];
  /** How the record sorts its languages: its own (dragged) order, or by name. */
  recordSort: RecordSort;
  /** The base language stays first in the record, whatever the sort. */
  recordBaseFirst: boolean;
  /** Key open as a record (a form with a field per language); "" shows the table, or lets the key panel open its first key. */
  key: string;
};

const DEFAULT: ViewState = { scope: "", recursive: true, query: "", filter: "all", hidden: [], order: [], sort: undefined, size: 0, page: 1, groupSort: "asc", grouped: true, groups: {}, columns: {}, recordOrder: [], recordSort: "custom", recordBaseFirst: true, key: "" };

function parse(hash: string): ViewState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const filter = params.get("filter");
  return {
    scope: params.get("scope") ?? "",
    recursive: params.get("sub") !== "0",
    query: params.get("q") ?? "",
    filter: filter === "missing" || filter === "warnings" ? filter : "all",
    hidden: (params.get("hide") ?? "").split(",").filter(Boolean),
    order: (params.get("order") ?? "").split(",").filter(Boolean),
    sort: parseSort(params.get("sort")),
    size: PAGE_SIZES.find((n) => String(n) === params.get("size")) ?? 0,
    page: Math.max(1, Math.floor(Number(params.get("page"))) || 1),
    groupSort: params.get("gsort") === "desc" ? "desc" : "asc",
    grouped: params.get("flat") !== "1",
    // in=<path>:<column>:<query>
    groups: params.getAll("in").reduce<GroupFilters>((groups, value) => {
      const match = /^([^:]*):([^:]+):(.+)$/s.exec(value);
      return match ? withGroupFilter(groups, match[1]!, match[2]!, match[3]!) : groups;
    }, {}),
    // col=<column>:<query>
    columns: Object.fromEntries(
      params.getAll("col").flatMap((value) => {
        const match = /^([^:]+):(.+)$/s.exec(value);
        return match ? [[match[1]!, match[2]!]] : [];
      }),
    ),
    recordOrder: (params.get("rorder") ?? "").split(",").filter(Boolean),
    recordSort: params.get("rsort") === "asc" || params.get("rsort") === "desc" ? (params.get("rsort") as RecordSort) : "custom",
    recordBaseFirst: params.get("rbase") !== "0",
    key: params.get("key") ?? "",
  };
}

/** "key:desc", "en:asc" (a locale column) */
function parseSort(value: string | null): Sort | undefined {
  const match = /^(.+):(asc|desc)$/.exec(value ?? "");
  if (!match) return undefined;
  const [, column, dir] = match as unknown as [string, string, "asc" | "desc"];
  return { column: column === "key" ? "key" : `locale:${column}`, dir };
}

function serialize(state: ViewState): string {
  const params = new URLSearchParams();
  if (state.scope) params.set("scope", state.scope);
  if (!state.recursive) params.set("sub", "0");
  if (state.query) params.set("q", state.query);
  if (state.filter !== "all") params.set("filter", state.filter);
  if (state.hidden.length) params.set("hide", state.hidden.join(","));
  if (state.order.length) params.set("order", state.order.join(","));
  if (state.sort) params.set("sort", `${state.sort.column.replace(/^locale:/, "")}:${state.sort.dir}`);
  if (state.size) params.set("size", String(state.size));
  if (state.size && state.page > 1) params.set("page", String(state.page));
  if (state.groupSort === "desc") params.set("gsort", "desc");
  if (!state.grouped) params.set("flat", "1");
  for (const [path, columns] of Object.entries(state.groups)) {
    for (const [column, query] of Object.entries(columns)) if (query) params.append("in", `${path}:${column}:${query}`);
  }
  for (const [column, query] of Object.entries(state.columns)) if (query) params.append("col", `${column}:${query}`);
  if (state.recordOrder.length) params.set("rorder", state.recordOrder.join(","));
  if (state.recordSort !== "custom") params.set("rsort", state.recordSort);
  if (!state.recordBaseFirst) params.set("rbase", "0");
  if (state.key) params.set("key", state.key);
  const s = params.toString();
  return s ? `#${s}` : "";
}

/** View state kept in the URL hash, so a reload or a shared link shows the same view. */
export function useViewState(): [ViewState, (patch: Partial<ViewState>, options?: { replace?: boolean }) => void] {
  const [state, setState] = useState<ViewState>(() => ({ ...DEFAULT, ...parse(location.hash) }));
  // The latest state, read by update() so history is written outside a setState updater:
  // React may run updaters twice (StrictMode), which pushed two history entries per navigation.
  const stateRef = useRef(state);

  useEffect(() => {
    const onHash = () => {
      stateRef.current = parse(location.hash);
      setState(stateRef.current);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const update = useCallback((patch: Partial<ViewState>, options?: { replace?: boolean }) => {
    const current = stateRef.current;
    const next = { ...current, ...patch };
    // A different selection of rows starts on its first page. (Not for group
    // filters: those are typed inside the grid, which a page change remounts.)
    const reshaped = (["scope", "recursive", "query", "filter", "columns", "sort", "size", "groupSort", "grouped"] as const).some(
      (k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(current[k]),
    );
    if (reshaped && !("page" in patch)) next.page = 1;
    const hash = serialize(next);
    // Scope changes and opening or closing a record are navigation (back button works); typing is not.
    // Stepping from one record to the next is not: back goes to the table.
    // Nor is what the app does by itself (replace).
    const navigates =
      (patch.scope !== undefined && patch.scope !== current.scope) ||
      (patch.key !== undefined && !patch.key !== !current.key);
    const method = navigates && !options?.replace ? "pushState" : "replaceState";
    history[method](null, "", hash || location.pathname + location.search);
    stateRef.current = next;
    setState(next);
  }, []);

  return [state, update];
}

/** Sets or (with "") removes one filter of the table's filter row. */
export function withColumnFilter(columns: Record<string, string>, column: string, value: string): Record<string, string> {
  const next = { ...columns };
  if (value) next[column] = value;
  else delete next[column];
  return next;
}

/** A yes/no preference of this browser, kept in localStorage (not in the URL: it is how you like to work, not a view). */
export function useStoredFlag(name: string, initial: boolean): [boolean, (value: boolean) => void] {
  const storageKey = `paraglide-editor.${name}`;
  const [value, setValue] = useState(() => {
    const stored = localStorage.getItem(storageKey);
    return stored === null ? initial : stored === "1";
  });
  const set = useCallback(
    (next: boolean) => {
      localStorage.setItem(storageKey, next ? "1" : "0");
      setValue(next);
    },
    [storageKey],
  );
  return [value, set];
}
