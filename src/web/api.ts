import { useCallback, useEffect, useRef, useState } from "react";
import type { Catalog, CreateRequest, CreateResponse, Entry, ErrorResponse, RemoveKeysRequest, RemoveKeysResponse, RenameRequest, RenameResponse, SaveRequest, SaveResponse, Setup, SetupAction, Snippet } from "../shared/types.ts";
import { compareKeys } from "../shared/filter.ts";
import { ApiError, type Problem } from "./i18n.ts";

export type Connection = "connecting" | "live" | "offline";

export type CatalogState = {
  catalog: Catalog | undefined;
  error: Problem | undefined;
  connection: Connection;
  /** Set briefly when the files changed on disk and the catalog was reloaded. */
  lastExternalReload: Date | undefined;
  /** Reads the files from disk again; a failure ends up in `error`. */
  reload: () => Promise<void>;
  save: (request: SaveRequest) => Promise<Entry>;
  /** Creates keys, all or none. */
  create: (request: CreateRequest) => Promise<Entry[]>;
  /** Gives keys new names, all or none. */
  rename: (request: RenameRequest) => Promise<void>;
  /** Deletes keys from every language, all or none. */
  removeKeys: (request: RemoveKeysRequest) => Promise<void>;
};

async function fetchCatalog(): Promise<Catalog> {
  const res = await fetch("/api/catalog");
  if (!res.ok) throw new ApiError("load_catalog", `Could not load the catalog (${res.status})`, { status: String(res.status) });
  return (await res.json()) as Catalog;
}

export function useCatalog(): CatalogState {
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState<Problem>();
  const [connection, setConnection] = useState<Connection>("connecting");
  const [lastExternalReload, setLastExternalReload] = useState<Date>();
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchCatalog();
      if (next.revision >= revision.current) {
        revision.current = next.revision;
        setCatalog(next);
      }
      setError(undefined);
    } catch (e) {
      setError(toProblem(e));
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/reload", { method: "POST" });
      const body = (await res.json()) as { revision: number } | ErrorResponse;
      if ("error" in body) throw new ApiError(body.code, body.error, body.params);
      // The catalog follows through the "reload" event, or here if the events are down.
      setLastExternalReload(new Date());
      await refresh();
    } catch (e) {
      setError(toProblem(e));
    }
  }, [refresh]);

  useEffect(() => {
    void refresh();
    const events = new EventSource("/api/events");
    events.addEventListener("open", () => setConnection("live"));
    events.addEventListener("error", () => setConnection("offline"));
    events.addEventListener("hello", (e) => {
      setConnection("live");
      // Reconnected after the server restarted or we missed events.
      if (Number(JSON.parse((e as MessageEvent<string>).data).revision) !== revision.current) void refresh();
    });
    events.addEventListener("reload", () => {
      setLastExternalReload(new Date());
      void refresh();
    });
    events.addEventListener("saved", (e) => {
      // Saves from another tab; our own saves already advanced `revision`.
      if (Number(JSON.parse((e as MessageEvent<string>).data).revision) > revision.current) void refresh();
    });
    events.addEventListener("problem", (e) => {
      const data = (e as MessageEvent<string>).data;
      if (!data) return;
      const { code, detail } = JSON.parse(data) as { code: string; detail: string };
      setError({ code, params: { detail }, message: detail });
    });
    return () => events.close();
  }, [refresh]);

  const save = useCallback(async (request: SaveRequest): Promise<Entry> => {
    const res = await fetch("/api/messages", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    const body = (await res.json()) as SaveResponse;
    if ("error" in body) throw new ApiError(body.code, body.error, body.params);
    revision.current = Math.max(revision.current, body.revision);
    setCatalog((current) =>
      current && {
        ...current,
        revision: body.revision,
        entries: current.entries.map((entry) => (entry.key === body.entry.key ? body.entry : entry)),
      },
    );
    return body.entry;
  }, []);

  const create = useCallback(async (request: CreateRequest): Promise<Entry[]> => {
    const res = await fetch("/api/keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    const body = (await res.json()) as CreateResponse;
    if ("error" in body) throw new ApiError(body.code, body.error, body.params);
    revision.current = Math.max(revision.current, body.revision);
    const added = new Set(body.entries.map((e) => e.key));
    setCatalog((current) =>
      current && {
        ...current,
        revision: body.revision,
        entries: [...current.entries.filter((e) => !added.has(e.key)), ...body.entries].sort((a, b) => compareKeys(a.key, b.key)),
      },
    );
    return body.entries;
  }, []);

  /** Posts a change of the key set and reads the catalog it led to. */
  const changeKeys = useCallback(
    async (url: string, request: RenameRequest | RemoveKeysRequest) => {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
      const body = (await res.json()) as RenameResponse | RemoveKeysResponse;
      if ("error" in body) throw new ApiError(body.code, body.error, body.params);
      revision.current = Math.max(revision.current, body.revision);
      await refresh();
    },
    [refresh],
  );
  const rename = useCallback((request: RenameRequest) => changeKeys("/api/keys/rename", request), [changeKeys]);
  const removeKeys = useCallback((request: RemoveKeysRequest) => changeKeys("/api/keys/remove", request), [changeKeys]);

  return { catalog, error, connection, lastExternalReload, reload, save, create, rename, removeKeys };
}

/**
 * A key's message in each language as written in the files, fetched again for every
 * revision (a change of another key can move it). Undefined until loaded, or when not `enabled`.
 */
export function useSnippets(key: string, revision: number, enabled: boolean): { snippets?: Record<string, Snippet>; error?: Problem } {
  const [loaded, setLoaded] = useState<{ key: string; snippets?: Record<string, Snippet>; error?: Problem }>();
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const load = async () => {
      const res = await fetch(`/api/snippets?${new URLSearchParams({ key })}`, { signal: abort.signal });
      const body: unknown = await res.json();
      if (!res.ok) {
        const { code, error, params } = body as ErrorResponse;
        throw new ApiError(code, error, params);
      }
      return body as Record<string, Snippet>;
    };
    load().then(
      (snippets) => !abort.signal.aborted && setLoaded({ key, snippets }),
      (e: unknown) => !abort.signal.aborted && setLoaded({ key, error: toProblem(e) }),
    );
    return () => abort.abort();
  }, [key, revision, enabled]);
  return enabled && loaded?.key === key ? loaded : {};
}

function toProblem(e: unknown): Problem {
  return e instanceof ApiError ? e : { code: "internal", message: e instanceof Error ? e.message : String(e) };
}

export async function fetchSetup(): Promise<Setup> {
  const res = await fetch("/api/setup");
  if (!res.ok) throw new ApiError("setup", `Could not load the file settings (${res.status})`, { status: String(res.status) });
  return (await res.json()) as Setup;
}

/** Changes linked files or languages. The catalog reloads through the "saved" event. */
export async function changeSetup(action: SetupAction): Promise<Setup> {
  const res = await fetch("/api/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(action),
  });
  const body = (await res.json()) as { setup: Setup } | ErrorResponse;
  if ("error" in body) throw new ApiError(body.code, body.error, body.params);
  return body.setup;
}
