import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { ProjectStore, UserError } from "./project.ts";
import { watchFiles } from "./watch.ts";
import { applySetup, parseSetupAction, readSetup } from "./setup.ts";
import { TextSyntaxError } from "../shared/text.ts";
import type { CreateRequest, ErrorResponse, RemoveKeysRequest, RemoveUnusedRequest, RenameRequest, SaveMessagesRequest, SaveRequest } from "../shared/types.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export type StartedServer = { url: string; close: () => Promise<void> };

export async function startServer(options: {
  store: ProjectStore;
  /** Directory with the built UI; requests outside /api are served from here. */
  webDir: string | undefined;
  port: number;
  host?: string;
  /** Try the following ports when `port` is taken. */
  portAttempts?: number;
}): Promise<StartedServer> {
  const { store, webDir } = options;
  const host = options.host ?? "127.0.0.1";
  const clients = new Set<http.ServerResponse>();

  const broadcast = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) client.write(payload);
  };

  let stopWatching = () => {};
  const rewatch = () => {
    stopWatching();
    stopWatching = watchFiles(store.watchedFiles, onFilesChanged);
  };
  const onFilesChanged = () => {
    store.reloadIfChanged().catch((error: unknown) => {
      const detail = error instanceof UserError ? error.params["detail"] : String(error);
      broadcast("problem", { code: "reload_failed", detail });
    });
  };
  store.onReload = () => {
    rewatch(); // locales or pathPattern may have changed
    broadcast("reload", { revision: store.catalog.revision });
  };
  rewatch();

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) return void res.end();
      if (error instanceof UserError) {
        sendJson(res, 400, { error: error.message, code: error.code, params: error.params } satisfies ErrorResponse);
      } else if (error instanceof TextSyntaxError) {
        const params = error.text === undefined ? undefined : { text: error.text };
        sendJson(res, 400, { error: error.message, code: error.code, params } satisfies ErrorResponse);
      } else {
        console.error(error);
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error), code: "internal" } satisfies ErrorResponse);
      }
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isLocalRequest(req)) {
      sendJson(res, 403, { error: "Only local requests are allowed.", code: "forbidden" } satisfies ErrorResponse);
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/api/catalog" && req.method === "GET") {
      sendJson(res, 200, store.catalog);
      return;
    }

    if (url.pathname === "/api/reload" && req.method === "POST") {
      await store.reload();
      sendJson(res, 200, { revision: store.catalog.revision });
      return;
    }

    if (url.pathname === "/api/check" && req.method === "GET") {
      sendJson(res, 200, await store.check());
      return;
    }

    if (url.pathname === "/api/check/unused" && req.method === "POST") {
      const result = await store.removeUnused(parseRemoveUnused(await readJson(req)));
      sendJson(res, 200, result);
      if (result.removed > 0) broadcast("saved", { revision: result.revision });
      return;
    }

    if (url.pathname === "/api/snippets" && req.method === "GET") {
      sendJson(res, 200, store.snippets(url.searchParams.get("key") ?? ""));
      return;
    }

    if (url.pathname === "/api/messages" && req.method === "PUT") {
      const body = (await readJson(req)) as Record<string, unknown>;
      if (typeof body["key"] !== "string") throw new UserError("bad_request", "Expected { key, locale, text } or { key, messages }.");
      let request: SaveRequest;
      if (body["messages"] !== undefined) {
        if (typeof body["messages"] !== "object" || body["messages"] === null || Array.isArray(body["messages"])) {
          throw new UserError("bad_request", "Expected messages: { [locale]: { selectors, variants } }.");
        }
        request = {
          key: body["key"],
          messages: body["messages"] as SaveMessagesRequest["messages"],
          ...(body["declarations"] !== undefined ? { declarations: body["declarations"] as SaveMessagesRequest["declarations"] } : {}),
        };
      } else {
        if (typeof body["locale"] !== "string" || typeof body["text"] !== "string") {
          throw new UserError("bad_request", "Expected { key, locale, text } or { key, messages }.");
        }
        request = { key: body["key"], locale: body["locale"], text: body["text"] };
      }
      const result = await store.save(request);
      sendJson(res, 200, result);
      broadcast("saved", { revision: result.revision, key: request.key });
      return;
    }

    if (url.pathname === "/api/keys" && req.method === "POST") {
      const result = await store.create(parseCreate(await readJson(req)));
      sendJson(res, 200, result);
      broadcast("saved", { revision: result.revision });
      return;
    }

    if (url.pathname === "/api/keys/rename" && req.method === "POST") {
      const result = await store.rename(parseRename(await readJson(req)));
      sendJson(res, 200, result);
      broadcast("saved", { revision: result.revision });
      return;
    }

    if (url.pathname === "/api/keys/remove" && req.method === "POST") {
      const result = await store.removeKeys(parseRemoveKeys(await readJson(req)));
      sendJson(res, 200, result);
      broadcast("saved", { revision: result.revision });
      return;
    }

    if (url.pathname === "/api/setup" && req.method === "GET") {
      sendJson(res, 200, readSetup(store.projectPath));
      return;
    }

    if (url.pathname === "/api/setup" && req.method === "POST") {
      const action = parseSetupAction(await readJson(req));
      await store.change(() => applySetup(store.projectPath, action));
      rewatch(); // locales or pathPatterns may have changed
      sendJson(res, 200, { setup: readSetup(store.projectPath), revision: store.catalog.revision });
      broadcast("saved", { revision: store.catalog.revision });
      return;
    }

    if (url.pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ revision: store.catalog.revision })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Unknown endpoint.", code: "bad_request" } satisfies ErrorResponse);
      return;
    }

    serveStatic(webDir, url.pathname, res);
  }

  const port = await listen(server, options.port, host, options.portAttempts ?? 20);
  return {
    url: `http://${host === "127.0.0.1" ? "localhost" : host}:${port}`,
    close: async () => {
      store.onReload = undefined;
      stopWatching();
      for (const client of clients) client.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function parseRename(body: unknown): RenameRequest {
  const renames = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["renames"] : undefined;
  const isPair = (r: unknown) => typeof r === "object" && r !== null && typeof (r as Record<string, unknown>)["from"] === "string" && typeof (r as Record<string, unknown>)["to"] === "string";
  if (!Array.isArray(renames) || !renames.every(isPair)) throw new UserError("bad_request", "Expected { renames: [{ from, to }] }.");
  return { renames: renames.map((r: { from: string; to: string }) => ({ from: r.from, to: r.to })) };
}

function parseRemoveKeys(body: unknown): RemoveKeysRequest {
  const keys = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["keys"] : undefined;
  if (!Array.isArray(keys) || !keys.every((k: unknown) => typeof k === "string")) throw new UserError("bad_request", "Expected { keys: [string] }.");
  return { keys: keys as string[] };
}

function parseRemoveUnused(body: unknown): RemoveUnusedRequest {
  const variables = typeof body === "object" && body !== null ? (body as Record<string, unknown>)["variables"] : undefined;
  if (
    !Array.isArray(variables) ||
    !variables.every((v: unknown) => typeof v === "object" && v !== null && typeof (v as Record<string, unknown>)["key"] === "string" && typeof (v as Record<string, unknown>)["name"] === "string")
  ) {
    throw new UserError("bad_request", "Expected { variables: [{ key, name }] }.");
  }
  return { variables: variables as RemoveUnusedRequest["variables"] };
}

/** Checks the outline of a CreateRequest; the store validates the keys and messages. */
function parseCreate(body: unknown): CreateRequest {
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const keys = isObject(body) ? body["keys"] : undefined;
  const source = isObject(body) ? body["source"] : undefined;
  if (
    !Array.isArray(keys) ||
    keys.length === 0 ||
    !keys.every((k: unknown) => isObject(k) && typeof k["key"] === "string" && isObject(k["messages"])) ||
    (source !== undefined && typeof source !== "string")
  ) {
    throw new UserError("bad_request", "Expected { keys: [{ key, messages }], source? }.");
  }
  return { keys: keys as CreateRequest["keys"], ...(source !== undefined ? { source } : {}) };
}

/** Blocks DNS-rebinding and cross-site writes: only localhost hosts/origins. */
function isLocalRequest(req: http.IncomingMessage): boolean {
  const isLocalHost = (value: string) => {
    try {
      const hostname = new URL(value.includes("://") ? value : `http://${value}`).hostname;
      return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
    } catch {
      return false;
    }
  };
  if (!req.headers.host || !isLocalHost(req.headers.host)) return false;
  const origin = req.headers.origin;
  return origin === undefined || isLocalHost(origin);
}

function serveStatic(webDir: string | undefined, pathname: string, res: http.ServerResponse): void {
  if (!webDir || !fs.existsSync(path.join(webDir, "index.html"))) {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("paraglide-editor: the UI is not built. Run `bun run build`, or `bun run dev` for development.\n");
    return;
  }
  const requested = path.normalize(path.join(webDir, decodeURIComponent(pathname)));
  const inside = requested.startsWith(webDir + path.sep);
  const file = inside && fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(webDir, "index.html");
  const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    "content-type": type,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });
  fs.createReadStream(file).pipe(res);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 1_000_000) throw new UserError("bad_request", "Request too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new UserError("bad_request", "Invalid JSON.");
  }
}

function listen(server: http.Server, port: number, host: string, attempts: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let current = port;
    const tryListen = () => {
      server.once("error", onError);
      server.listen(current, host, () => {
        server.off("error", onError);
        resolve((server.address() as AddressInfo).port);
      });
    };
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" && port !== 0 && current < port + attempts) {
        current++;
        tryListen();
      } else {
        reject(error);
      }
    };
    tryListen();
  });
}
