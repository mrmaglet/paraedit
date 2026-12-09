#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadProjectFromDirectory, saveProjectToDirectory } from "@inlang/sdk";
import { createRequire } from "node:module";
import http from "node:http";
// src/shared/text.ts
var IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** A malformed message. `code` and `text` let the UI show a translated explanation. */
var TextSyntaxError = class extends Error {
	code;
	text;
	constructor(code, text) {
		super(code === "unclosed" ? "A { has no matching }. Write \\{ for a literal brace." : code === "unopened" ? "A } has no matching {. Write \\} for a literal brace." : `${text} is not a valid variable name. Write \\{ for a literal brace.`);
		this.code = code;
		this.text = text;
	}
};
function isSimplePattern(pattern) {
	return pattern.every((node) => node.type === "text" || node.type === "expression" && node["annotation"] === void 0 && node["arg"]?.type === "variable-reference");
}
function escapeText(value) {
	return value.replace(/[\\{}]/g, (c) => `\\${c}`);
}
/** Pattern → editable text. Non-simple nodes are rendered for display only. */
function patternToText(pattern) {
	return pattern.map(nodeToText).join("");
}
function nodeToText(node) {
	if (node.type === "text") return escapeText(String(node["value"] ?? ""));
	if (node.type === "expression") {
		const arg = node["arg"];
		const argText = arg?.type === "variable-reference" ? arg.name ?? "" : `|${arg?.value ?? ""}|`;
		const annotation = node["annotation"];
		return annotation?.name ? `{${argText}: ${annotation.name}}` : `{${argText}}`;
	}
	if (node.type === "markup-start") return `{#${String(node["name"])}}`;
	if (node.type === "markup-end") return `{/${String(node["name"])}}`;
	if (node.type === "markup-standalone") return `{#${String(node["name"])}/}`;
	return "{…}";
}
/** Editable text → pattern. Throws TextSyntaxError for malformed input. */
function textToPattern(text) {
	const out = [];
	let buffer = "";
	const flush = () => {
		if (buffer) out.push({
			type: "text",
			value: buffer
		});
		buffer = "";
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "\\") {
			const next = text[i + 1];
			if (next === "{" || next === "}" || next === "\\") {
				buffer += next;
				i++;
			} else buffer += c;
		} else if (c === "{") {
			const end = text.indexOf("}", i + 1);
			if (end === -1) throw new TextSyntaxError("unclosed");
			const name = text.slice(i + 1, end).trim();
			if (!IDENTIFIER.test(name)) throw new TextSyntaxError("invalid_variable", text.slice(i, end + 1));
			flush();
			out.push({
				type: "expression",
				arg: {
					type: "variable-reference",
					name
				}
			});
			i = end;
		} else if (c === "}") throw new TextSyntaxError("unopened");
		else buffer += c;
	}
	flush();
	return out;
}
/** Variable names in a pattern, in order of first appearance. */
function patternVariables(pattern) {
	const names = /* @__PURE__ */ new Set();
	for (const node of pattern) {
		if (node.type !== "expression") continue;
		const arg = node["arg"];
		if (arg?.type === "variable-reference" && arg.name) names.add(arg.name);
	}
	return [...names];
}
// src/server/format.ts
var loaded = /* @__PURE__ */ new Map();
/**
* Formats a file with the Prettier installed in the user's project, if any.
* Prettier is looked up from the file's own directory upwards, so a monorepo
* with Prettier at the root works too. Files in .prettierignore are left alone.
* Without Prettier, or on any error, the file keeps the SDK's formatting.
*/
async function formatWithProjectPrettier(file) {
	try {
		const prettier = await loadPrettier(path.dirname(file));
		if (!prettier) return false;
		const ignorePath = findUp(path.dirname(file), ".prettierignore");
		if ((await prettier.getFileInfo(file, ignorePath ? { ignorePath } : {})).ignored) return false;
		const config = await prettier.resolveConfig(file) ?? {};
		const source = fs.readFileSync(file, "utf8");
		const formatted = await prettier.format(source, {
			...config,
			filepath: file
		});
		if (formatted !== source) fs.writeFileSync(file, formatted);
		return true;
	} catch (error) {
		console.warn(`paraedit: could not run Prettier on ${file}: ${String(error)}`);
		return false;
	}
}
function loadPrettier(fromDir) {
	let resolved;
	try {
		resolved = createRequire(path.join(fromDir, "noop.js")).resolve("prettier");
	} catch {
		return Promise.resolve(void 0);
	}
	let promise = loaded.get(resolved);
	if (!promise) {
		promise = import(pathToFileURL(resolved).href).then((mod) => typeof mod.format === "function" ? mod : mod.default);
		loaded.set(resolved, promise);
	}
	return promise;
}
function findUp(dir, name) {
	for (let current = dir;; current = path.dirname(current)) {
		const candidate = path.join(current, name);
		if (fs.existsSync(candidate)) return candidate;
		if (fs.existsSync(path.join(current, ".git")) || path.dirname(current) === current) return void 0;
	}
}
// src/shared/filter.ts
/**
* Sorts keys segment by segment, with a namespace's own keys before its
* sub-namespaces, so every namespace's direct keys are contiguous:
* "a.x", "a.z", "a.b.c", "b".
*/
function compareKeys(a, b) {
	const as = a.split(".");
	const bs = b.split(".");
	for (let i = 0; i < Math.min(as.length, bs.length); i++) {
		const x = as[i];
		const y = bs[i];
		if (x !== y) {
			const aLeaf = i === as.length - 1;
			if (aLeaf !== (i === bs.length - 1)) return aLeaf ? -1 : 1;
			return x < y ? -1 : 1;
		}
	}
	return as.length - bs.length;
}
// src/server/project.ts
/** A request the user can fix; `code` and `params` let the UI translate it. */
var UserError = class extends Error {
	code;
	params;
	constructor(code, message, params = {}) {
		super(message);
		this.code = code;
		this.params = params;
	}
};
/**
* Owns the loaded inlang project. All loads and saves run one at a time
* through `queue`, so a reload never interleaves with a save.
*/
var ProjectStore = class {
	projectPath;
	#project;
	#catalog;
	#revision = 0;
	#queue = Promise.resolve();
	/** File contents as paraedit last read or wrote them, to tell our own writes from others'. */
	#snapshot = /* @__PURE__ */ new Map();
	constructor(projectPath) {
		this.projectPath = path.resolve(projectPath);
	}
	get catalog() {
		if (!this.#catalog) throw new Error("Project is not loaded");
		return this.#catalog;
	}
	/** Files whose changes should trigger a reload: settings.json and all message files. */
	get watchedFiles() {
		return [path.join(this.projectPath, "settings.json"), ...this.#messageFiles()];
	}
	load() {
		return this.#enqueue(() => this.#load());
	}
	/** Reloads if a watched file differs from what paraedit last saw. Resolves true if it reloaded. */
	reloadIfChanged() {
		return this.#enqueue(async () => {
			if (this.#snapshotMatchesDisk()) return false;
			await this.#load();
			return true;
		});
	}
	save(request) {
		return this.#enqueue(() => this.#save(request));
	}
	async close() {
		await this.#enqueue(async () => {
			await this.#project?.close();
			this.#project = void 0;
		});
	}
	#enqueue(task) {
		const run = this.#queue.then(task, task);
		this.#queue = run.catch(() => void 0);
		return run;
	}
	async #load() {
		const previous = this.#project;
		this.#project = await loadProjectFromDirectory({
			path: this.projectPath,
			fs
		});
		await previous?.close();
		this.#catalog = await this.#buildCatalog();
		this.#takeSnapshot();
		return this.#catalog;
	}
	async #save({ key, locale, text }) {
		const project = this.#project;
		if (!project) throw new Error("Project is not loaded");
		if (!(await project.settings.get()).locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });
		const pattern = textToPattern(text);
		const db = project.db;
		const bundle = await db.selectFrom("inlang_bundle").select(["id", "declarations"]).where("id", "=", key).executeTakeFirst();
		if (!bundle) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });
		const message = await db.selectFrom("inlang_message").select(["id", "selectors"]).where("bundle_id", "=", key).where("locale", "=", locale).executeTakeFirst();
		if (message) {
			const variants = await db.selectFrom("inlang_variant").select([
				"id",
				"matches",
				"pattern"
			]).where("message_id", "=", message.id).execute();
			const only = variants[0];
			if (variants.length !== 1 || !only || message.selectors.length > 0 || only.matches.length > 0 || !isSimplePattern(only.pattern)) throw new UserError("not_editable", "This message has variants or functions and can't be edited in paraedit yet.");
			await db.updateTable("inlang_variant").set({ pattern }).where("id", "=", only.id).execute();
		} else {
			const created = await db.insertInto("inlang_message").values({
				bundle_id: key,
				locale
			}).returning("id").executeTakeFirstOrThrow();
			await db.insertInto("inlang_variant").values({
				message_id: created.id,
				pattern
			}).execute();
		}
		const declared = new Set(bundle.declarations.map((d) => d.name));
		const added = patternVariables(pattern).filter((name) => !declared.has(name));
		if (added.length > 0) await db.updateTable("inlang_bundle").set({ declarations: [...bundle.declarations, ...added.map((name) => ({
			type: "input-variable",
			name
		}))] }).where("id", "=", key).execute();
		const before = this.#readFiles(this.#messageFiles());
		await saveProjectToDirectory({
			project,
			path: this.projectPath,
			fs
		});
		const changed = [...this.#readFiles(this.#messageFiles())].filter(([file, content]) => content !== null && content !== before.get(file));
		for (const [file] of changed) await formatWithProjectPrettier(file);
		this.#catalog = await this.#buildCatalog();
		this.#takeSnapshot();
		const entry = this.#catalog.entries.find((e) => e.key === key);
		if (!entry) throw new Error(`Key disappeared after save: ${key}`);
		return {
			entry,
			revision: this.#catalog.revision
		};
	}
	async #buildCatalog() {
		const project = this.#project;
		if (!project) throw new Error("Project is not loaded");
		const settings = await project.settings.get();
		const db = project.db;
		const [bundles, messages, variants, errors] = await Promise.all([
			db.selectFrom("inlang_bundle").select(["id"]).execute(),
			db.selectFrom("inlang_message").select([
				"id",
				"bundle_id",
				"locale",
				"selectors"
			]).execute(),
			db.selectFrom("inlang_variant").select([
				"id",
				"message_id",
				"matches",
				"pattern"
			]).execute(),
			project.errors.get()
		]);
		const variantsByMessage = Map.groupBy(variants, (v) => v.message_id);
		const entries = new Map(bundles.map((b) => [b.id, {
			key: b.id,
			cells: {}
		}]));
		for (const message of messages) {
			const entry = entries.get(message.bundle_id);
			if (!entry) continue;
			entry.cells[message.locale] = toCell(message.selectors.length, variantsByMessage.get(message.id) ?? []);
		}
		const parent = path.dirname(this.projectPath);
		return {
			projectPath: this.projectPath,
			baseLocale: settings.baseLocale,
			locales: [settings.baseLocale, ...settings.locales.filter((l) => l !== settings.baseLocale)],
			files: this.#messageFiles().map((f) => path.relative(parent, f)),
			entries: [...entries.values()].sort((a, b) => compareKeys(a.key, b.key)),
			errors: errors.map((e) => e.message || String(e)),
			revision: ++this.#revision
		};
	}
	/** Message files from the message-format plugin's pathPattern, one per locale. */
	#messageFiles() {
		const settings = readSettings(this.projectPath);
		const plugin = settings?.["plugin.inlang.messageFormat"];
		const patterns = plugin?.pathPattern === void 0 ? [] : [plugin.pathPattern].flat();
		const locales = Array.isArray(settings?.["locales"]) ? settings["locales"] : [];
		const parent = path.dirname(this.projectPath);
		return patterns.flatMap((pattern) => locales.map((locale) => path.resolve(parent, pattern.replaceAll("{locale}", locale).replaceAll("{languageTag}", locale))));
	}
	#readFiles(files) {
		return new Map(files.map((file) => [file, readOrNull(file)]));
	}
	#takeSnapshot() {
		this.#snapshot = this.#readFiles(this.watchedFiles);
	}
	#snapshotMatchesDisk() {
		const files = this.watchedFiles;
		if (files.length !== this.#snapshot.size) return false;
		return files.every((file) => this.#snapshot.get(file) === readOrNull(file));
	}
};
function toCell(selectorCount, variants) {
	const only = variants[0];
	if (variants.length === 1 && only && selectorCount === 0 && only.matches.length === 0) {
		const pattern = only.pattern;
		return {
			text: patternToText(pattern),
			editable: isSimplePattern(pattern),
			variables: patternVariables(pattern)
		};
	}
	const variables = /* @__PURE__ */ new Set();
	for (const v of variants) for (const name of patternVariables(v.pattern)) variables.add(name);
	return {
		text: "",
		editable: false,
		variables: [...variables],
		variants: variants.map((v) => ({
			match: v.matches.map((m) => m.type === "literal-match" ? `${m.key}=${m.value}` : `${m.key}=*`).join(", ") || "*",
			text: patternToText(v.pattern)
		}))
	};
}
function readOrNull(file) {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}
function readSettings(projectPath) {
	const raw = readOrNull(path.join(projectPath, "settings.json"));
	if (raw === null) return void 0;
	try {
		return JSON.parse(raw);
	} catch {
		return;
	}
}
// src/server/watch.ts
/**
* Watches a set of files by watching their directories (so files that are
* created, or replaced by editors that write a new file, are noticed too).
* Calls `onChange` once per burst of events.
*/
function watchFiles(files, onChange, delayMs = 150) {
	const byDir = /* @__PURE__ */ new Map();
	for (const file of files) {
		const dir = path.dirname(file);
		if (!byDir.has(dir)) byDir.set(dir, /* @__PURE__ */ new Set());
		byDir.get(dir).add(path.basename(file));
	}
	let timer;
	const trigger = () => {
		clearTimeout(timer);
		timer = setTimeout(onChange, delayMs);
	};
	const watchers = [];
	for (const [dir, names] of byDir) try {
		const watcher = fs.watch(dir, (_event, filename) => {
			if (filename === null || names.has(filename.toString())) trigger();
		});
		watcher.on("error", () => void 0);
		watchers.push(watcher);
	} catch {}
	return () => {
		clearTimeout(timer);
		for (const watcher of watchers) watcher.close();
	};
}
// src/server/http.ts
var CONTENT_TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".json": "application/json; charset=utf-8",
	".woff2": "font/woff2",
	".png": "image/png",
	".ico": "image/x-icon"
};
async function startServer(options) {
	const { store, webDir } = options;
	const host = options.host ?? "127.0.0.1";
	const clients = /* @__PURE__ */ new Set();
	const broadcast = (event, data) => {
		const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
		for (const client of clients) client.write(payload);
	};
	let stopWatching = () => {};
	const rewatch = () => {
		stopWatching();
		stopWatching = watchFiles(store.watchedFiles, onFilesChanged);
	};
	const onFilesChanged = () => {
		store.reloadIfChanged().then((reloaded) => {
			if (!reloaded) return;
			rewatch();
			broadcast("reload", { revision: store.catalog.revision });
		}, (error) => broadcast("problem", {
			code: "reload_failed",
			detail: String(error)
		}));
	};
	rewatch();
	const server = http.createServer((req, res) => {
		handle(req, res).catch((error) => {
			if (res.headersSent) return void res.end();
			if (error instanceof UserError) sendJson(res, 400, {
				error: error.message,
				code: error.code,
				params: error.params
			});
			else if (error instanceof TextSyntaxError) {
				const params = error.text === void 0 ? void 0 : { text: error.text };
				sendJson(res, 400, {
					error: error.message,
					code: error.code,
					params
				});
			} else {
				console.error(error);
				sendJson(res, 500, {
					error: error instanceof Error ? error.message : String(error),
					code: "internal"
				});
			}
		});
	});
	async function handle(req, res) {
		if (!isLocalRequest(req)) {
			sendJson(res, 403, {
				error: "Only local requests are allowed.",
				code: "forbidden"
			});
			return;
		}
		const url = new URL(req.url ?? "/", "http://localhost");
		if (url.pathname === "/api/catalog" && req.method === "GET") {
			sendJson(res, 200, store.catalog);
			return;
		}
		if (url.pathname === "/api/messages" && req.method === "PUT") {
			const body = await readJson(req);
			if (typeof body.key !== "string" || typeof body.locale !== "string" || typeof body.text !== "string") throw new UserError("bad_request", "Expected { key, locale, text }.");
			const result = await store.save({
				key: body.key,
				locale: body.locale,
				text: body.text
			});
			sendJson(res, 200, result);
			broadcast("saved", {
				revision: result.revision,
				key: body.key,
				locale: body.locale
			});
			return;
		}
		if (url.pathname === "/api/events" && req.method === "GET") {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive"
			});
			res.write(`event: hello\ndata: ${JSON.stringify({ revision: store.catalog.revision })}\n\n`);
			clients.add(res);
			const ping = setInterval(() => res.write(": ping\n\n"), 25e3);
			req.on("close", () => {
				clearInterval(ping);
				clients.delete(res);
			});
			return;
		}
		if (url.pathname.startsWith("/api/")) {
			sendJson(res, 404, {
				error: "Unknown endpoint.",
				code: "bad_request"
			});
			return;
		}
		serveStatic(webDir, url.pathname, res);
	}
	const port = await listen(server, options.port, host, options.portAttempts ?? 20);
	return {
		url: `http://${host === "127.0.0.1" ? "localhost" : host}:${port}`,
		close: async () => {
			stopWatching();
			for (const client of clients) client.end();
			await new Promise((resolve) => server.close(() => resolve()));
		}
	};
}
/** Blocks DNS-rebinding and cross-site writes: only localhost hosts/origins. */
function isLocalRequest(req) {
	const isLocalHost = (value) => {
		try {
			const hostname = new URL(value.includes("://") ? value : `http://${value}`).hostname;
			return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
		} catch {
			return false;
		}
	};
	if (!req.headers.host || !isLocalHost(req.headers.host)) return false;
	const origin = req.headers.origin;
	return origin === void 0 || isLocalHost(origin);
}
function serveStatic(webDir, pathname, res) {
	if (!webDir || !fs.existsSync(path.join(webDir, "index.html"))) {
		res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
		res.end("paraedit: the UI is not built. Run `bun run build`, or `bun run dev` for development.\n");
		return;
	}
	const requested = path.normalize(path.join(webDir, decodeURIComponent(pathname)));
	const file = requested.startsWith(webDir + path.sep) && fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(webDir, "index.html");
	const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
	const immutable = file.includes(`${path.sep}assets${path.sep}`);
	res.writeHead(200, {
		"content-type": type,
		"cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache"
	});
	fs.createReadStream(file).pipe(res);
}
function sendJson(res, status, body) {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	res.end(JSON.stringify(body));
}
async function readJson(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > 1e6) throw new UserError("bad_request", "Request too large.");
		chunks.push(chunk);
	}
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8"));
	} catch {
		throw new UserError("bad_request", "Invalid JSON.");
	}
}
function listen(server, port, host, attempts) {
	return new Promise((resolve, reject) => {
		let current = port;
		const tryListen = () => {
			server.once("error", onError);
			server.listen(current, host, () => {
				server.off("error", onError);
				resolve(server.address().port);
			});
		};
		const onError = (error) => {
			if (error.code === "EADDRINUSE" && port !== 0 && current < port + attempts) {
				current++;
				tryListen();
			} else reject(error);
		};
		tryListen();
	});
}
// src/cli.ts
var HELP = `paraedit – edit Paraglide JS translations in a table in your browser

Usage:
  paraedit [--project <path>] [--port <number>] [--no-open]

Options:
  -p, --project <path>  The project.inlang folder (or a folder containing it).
                        Without it, project.inlang is looked up in the current folder and below.
      --port <number>   Port to listen on (default 4747; the next free one if taken).
      --no-open         Don't open the browser.
  -h, --help            Show this help.
  -v, --version         Show the version.
`;
var SKIP_DIRS = /* @__PURE__ */ new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	".svelte-kit",
	".next",
	".output",
	"coverage"
]);
async function main() {
	const { values } = parseArgs({
		options: {
			project: {
				type: "string",
				short: "p"
			},
			port: { type: "string" },
			"no-open": { type: "boolean" },
			help: {
				type: "boolean",
				short: "h"
			},
			version: {
				type: "boolean",
				short: "v"
			}
		},
		strict: true
	});
	if (values.help) return void process.stdout.write(HELP);
	if (values.version) return void console.log(readVersion());
	const projectPath = values.project ? resolveProjectArg(values.project) : findProject(process.cwd());
	const port = values.port === void 0 ? 4747 : Number(values.port);
	if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`Invalid port: ${values.port}`);
	console.log(`paraedit: loading ${path.relative(process.cwd(), projectPath) || projectPath}`);
	const store = new ProjectStore(projectPath);
	const catalog = await store.load();
	for (const error of catalog.errors) console.warn(`paraedit: inlang warning: ${error}`);
	const here = path.dirname(fileURLToPath(import.meta.url));
	const server = await startServer({
		store,
		webDir: path.join(here, "web"),
		port
	});
	console.log(`paraedit: ${catalog.entries.length} keys, ${catalog.locales.join(", ")}`);
	console.log(`paraedit: running at ${server.url}  (Ctrl+C to quit)`);
	if (!values["no-open"]) openBrowser(server.url);
	const shutdown = () => {
		Promise.all([server.close(), store.close()]).finally(() => process.exit(0));
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
}
function resolveProjectArg(arg) {
	const resolved = path.resolve(arg);
	if (isProjectDir(resolved)) return resolved;
	const nested = path.join(resolved, "project.inlang");
	if (isProjectDir(nested)) return nested;
	fail(`No inlang project folder (with settings.json) found at ${resolved}`);
}
/** Breadth-first search for *.inlang directories, at most 4 levels down. */
function findProject(root) {
	const found = [];
	let level = [root];
	for (let depth = 0; depth <= 4 && level.length > 0 && found.length === 0; depth++) {
		const next = [];
		for (const dir of level) {
			let children;
			try {
				children = fs.readdirSync(dir, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const child of children) {
				if (!child.isDirectory()) continue;
				const full = path.join(dir, child.name);
				if (child.name.endsWith(".inlang") && isProjectDir(full)) found.push(full);
				else if (!child.name.startsWith(".") && !SKIP_DIRS.has(child.name)) next.push(full);
			}
		}
		level = next;
	}
	if (found.length === 1) return found[0];
	if (found.length === 0) fail("No project.inlang found here or in subfolders. Point to it with --project <path>.");
	fail(`Found several inlang projects; pick one with --project:\n${found.map((f) => `  ${path.relative(root, f)}`).join("\n")}`);
}
function isProjectDir(dir) {
	return fs.existsSync(path.join(dir, "settings.json"));
}
function openBrowser(url) {
	const [command, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", [
		"/c",
		"start",
		"",
		url
	]] : ["xdg-open", [url]];
	try {
		const child = spawn(command, args, {
			stdio: "ignore",
			detached: true
		});
		child.on("error", () => console.log(`paraedit: open ${url} in your browser`));
		child.unref();
	} catch {
		console.log(`paraedit: open ${url} in your browser`);
	}
}
function readVersion() {
	const file = fileURLToPath(new URL("../package.json", import.meta.url));
	return JSON.parse(fs.readFileSync(file, "utf8")).version;
}
function fail(message) {
	console.error(`paraedit: ${message}`);
	process.exit(1);
}
main().catch((error) => {
	console.error("paraedit:", error);
	process.exit(1);
});
export {};
