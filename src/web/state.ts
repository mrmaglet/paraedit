import { useCallback, useEffect, useState } from "react";

export type Filter = "all" | "missing" | "warnings";

export type ViewState = {
  /** Namespace shown, e.g. "exempel.admin"; "" for all keys. */
  scope: string;
  query: string;
  filter: Filter;
  /** Locales hidden from the table. */
  hidden: string[];
};

const DEFAULT: ViewState = { scope: "", query: "", filter: "all", hidden: [] };

function parse(hash: string): ViewState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const filter = params.get("filter");
  return {
    scope: params.get("scope") ?? "",
    query: params.get("q") ?? "",
    filter: filter === "missing" || filter === "warnings" ? filter : "all",
    hidden: (params.get("hide") ?? "").split(",").filter(Boolean),
  };
}

function serialize(state: ViewState): string {
  const params = new URLSearchParams();
  if (state.scope) params.set("scope", state.scope);
  if (state.query) params.set("q", state.query);
  if (state.filter !== "all") params.set("filter", state.filter);
  if (state.hidden.length) params.set("hide", state.hidden.join(","));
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
      const hash = serialize(next);
      // Scope changes are navigation (back button works); typing is not.
      const method = patch.scope !== undefined && patch.scope !== current.scope ? "pushState" : "replaceState";
      history[method](null, "", hash || location.pathname + location.search);
      return next;
    });
  }, []);

  return [state, update];
}
