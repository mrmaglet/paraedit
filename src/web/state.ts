import { useCallback, useEffect, useState } from "react";
import type { Sort } from "../shared/filter.ts";

export type Filter = "all" | "missing" | "warnings";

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
};

const DEFAULT: ViewState = { scope: "", query: "", filter: "all", hidden: [], order: [], sort: undefined, size: 0, page: 1, groupSort: "asc", grouped: true, groups: {} };

function parse(hash: string): ViewState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const filter = params.get("filter");
  return {
    scope: params.get("scope") ?? "",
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
  const s = params.toString();
  return s ? `#${s}` : "";
}

/** View state kept in the URL hash, so a reload or a shared link shows the same view. */
export function useViewState(): [ViewState, (patch: Partial<ViewState>) => void] {
  const [state, setState] = useState<ViewState>(() => ({ ...DEFAULT, ...parse(location.hash) }));

  useEffect(() => {
    const onHash = () => setState(parse(location.hash));
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const update = useCallback((patch: Partial<ViewState>) => {
    setState((current) => {
      const next = { ...current, ...patch };
      // A different selection of rows starts on its first page. (Not for group
    // filters: those are typed inside the grid, which a page change remounts.)
      const reshaped = (["scope", "query", "filter", "sort", "size", "groupSort", "grouped"] as const).some(
        (k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(current[k]),
      );
      if (reshaped && !("page" in patch)) next.page = 1;
      const hash = serialize(next);
      // Scope changes are navigation (back button works); typing is not.
      const method = patch.scope !== undefined && patch.scope !== current.scope ? "pushState" : "replaceState";
      history[method](null, "", hash || location.pathname + location.search);
      return next;
    });
  }, []);

  return [state, update];
}
