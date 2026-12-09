#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import os from "node:os";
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
	#sources = [];
	/** Which source holds each key, and which holds each of its locales' messages. */
	#owners = /* @__PURE__ */ new Map();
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
	/** Runs `task` between loads and saves, then reloads if it changed any watched file. */
	change(task) {
		return this.#enqueue(async () => {
			const result = await task();
			if (!this.#snapshotMatchesDisk()) await this.#load();
			return result;
		});
	}
	async close() {
		await this.#enqueue(() => this.#closeSources(this.#sources));
		this.#sources = [];
	}
	#enqueue(task) {
		const run = this.#queue.then(task, task);
		this.#queue = run.catch(() => void 0);
		return run;
	}
	async #load() {
		const previous = this.#sources;
		this.#sources = await this.#loadSources();
		await this.#closeSources(previous);
		this.#catalog = await this.#buildCatalog();
		this.#takeSnapshot();
		return this.#catalog;
	}
	async #loadSources() {
		const settings = readSettings(this.projectPath);
		const patterns = settings ? pathPatterns(settings) : [];
		if (!settings || patterns.length <= 1) {
			const project = await loadProjectFromDirectory({
				path: this.projectPath,
				fs
			});
			return [{
				pattern: patterns[0] ?? "",
				project,
				temp: void 0
			}];
		}
		const root = path.dirname(this.projectPath);
		const sources = [];
		try {
			for (const pattern of patterns) {
				const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paraedit-"));
				const dir = path.join(temp, "project.inlang");
				fs.mkdirSync(dir);
				const cache = path.join(this.projectPath, "cache");
				if (fs.existsSync(cache)) fs.cpSync(cache, path.join(dir, "cache"), { recursive: true });
				let relative = path.relative(temp, path.resolve(root, pattern)).split(path.sep).join("/");
				if (!path.isAbsolute(relative) && !relative.startsWith(".")) relative = `./${relative}`;
				const copy = {
					...settings,
					"plugin.inlang.messageFormat": {
						...messageFormat(settings),
						pathPattern: relative
					}
				};
				fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(copy, null, 2));
				try {
					sources.push({
						pattern,
						project: await loadProjectFromDirectory({
							path: dir,
							fs
						}),
						temp
					});
				} catch (error) {
					fs.rmSync(temp, {
						recursive: true,
						force: true
					});
					throw error;
				}
			}
		} catch (error) {
			await this.#closeSources(sources);
			throw error;
		}
		return sources;
	}
	async #closeSources(sources) {
		for (const source of sources) {
			await source.project.close().catch(() => void 0);
			if (source.temp) fs.rmSync(source.temp, {
				recursive: true,
				force: true
			});
		}
	}
	async #save({ key, locale, text }) {
		const owner = this.#owners.get(key);
		const source = this.#sources[owner?.locales.get(locale) ?? owner?.key ?? 0];
		if (!source) throw new Error("Project is not loaded");
		const project = source.project;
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
		const dir = source.temp ? path.join(source.temp, "project.inlang") : this.projectPath;
		await saveProjectToDirectory({
			project,
			path: dir,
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
		const first = this.#sources[0];
		if (!first) throw new Error("Project is not loaded");
		const settings = await first.project.settings.get();
		const several = this.#sources.length > 1;
		const entries = /* @__PURE__ */ new Map();
		const owners = /* @__PURE__ */ new Map();
		const errors = [];
		for (const [index, source] of this.#sources.entries()) {
			const db = source.project.db;
			const [bundles, messages, variants, sourceErrors] = await Promise.all([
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
				source.project.errors.get()
			]);
			for (const e of sourceErrors) errors.push(e.message || String(e));
			const variantsByMessage = Map.groupBy(variants, (v) => v.message_id);
			const bundleIds = new Set(bundles.map((b) => b.id));
			for (const id of bundleIds) {
				if (entries.has(id)) {
					errors.push(`The key "${id}" is in the files of both ${entries.get(id).source} and ${source.pattern}; paraedit edits the first.`);
					continue;
				}
				entries.set(id, several ? {
					key: id,
					cells: {},
					source: source.pattern
				} : {
					key: id,
					cells: {}
				});
				owners.set(id, {
					key: index,
					locales: /* @__PURE__ */ new Map()
				});
			}
			for (const message of messages) {
				const entry = entries.get(message.bundle_id);
				const owner = owners.get(message.bundle_id);
				if (!entry || !owner || !bundleIds.has(message.bundle_id) || entry.cells[message.locale]) continue;
				entry.cells[message.locale] = toCell(message.selectors.length, variantsByMessage.get(message.id) ?? []);
				owner.locales.set(message.locale, index);
			}
		}
		this.#owners = owners;
		const parent = path.dirname(this.projectPath);
		return {
			projectPath: this.projectPath,
			baseLocale: settings.baseLocale,
			locales: [settings.baseLocale, ...settings.locales.filter((l) => l !== settings.baseLocale)],
			files: this.#messageFiles().map((f) => path.relative(parent, f)),
			patterns: this.#sources.map((s) => s.pattern).filter(Boolean),
			entries: [...entries.values()].sort((a, b) => compareKeys(a.key, b.key)),
			errors,
			revision: ++this.#revision
		};
	}
	/** Message files from the message-format plugin's pathPattern, one per locale. */
	#messageFiles() {
		const settings = readSettings(this.projectPath);
		if (!settings) return [];
		const parent = path.dirname(this.projectPath);
		return pathPatterns(settings).flatMap((pattern) => settingsLocales(settings).map((locale) => resolvePattern(parent, pattern, locale)));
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
function messageFormat(settings) {
	const plugin = settings["plugin.inlang.messageFormat"];
	return plugin && typeof plugin === "object" ? plugin : {};
}
/** The message-format plugin's pathPattern(s), always as a list. */
function pathPatterns(settings) {
	return [messageFormat(settings)["pathPattern"] ?? []].flat().filter((p) => typeof p === "string");
}
function settingsLocales(settings) {
	const locales = settings["locales"];
	return Array.isArray(locales) ? locales.filter((l) => typeof l === "string") : [];
}
/** The absolute file a pathPattern gives for a locale. */
function resolvePattern(root, pattern, locale) {
	return path.resolve(root, pattern.replaceAll("{locale}", locale).replaceAll("{languageTag}", locale));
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
// src/server/setup.ts
/**
* Linking message files: the message-format plugin's pathPatterns and the
* project's locales in project.inlang/settings.json, plus files on disk that
* could be linked.
*/
var MESSAGE_SCHEMA = "https://inlang.com/schema/inlang-message-format";
/** Folders never scanned for message files. */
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
function readSetup(projectPath) {
	const settings = requireSettings(projectPath);
	const root = path.dirname(projectPath);
	const locales = settingsLocales(settings);
	const patterns = pathPatterns(settings);
	return {
		root,
		settingsFile: path.join(projectPath, "settings.json"),
		baseLocale: typeof settings["baseLocale"] === "string" ? settings["baseLocale"] : locales[0] ?? "",
		locales,
		patterns: patterns.map((pattern) => ({
			pattern,
			files: locales.map((locale) => linkedFile(root, pattern, locale))
		})),
		suggestions: suggest(root, projectPath, patterns, locales)
	};
}
async function applySetup(projectPath, change) {
	const settings = requireSettings(projectPath);
	const root = path.dirname(projectPath);
	const patterns = pathPatterns(settings);
	const locales = settingsLocales(settings);
	switch (change.action) {
		case "add_pattern": {
			const pattern = normalizePattern(root, change.pattern);
			if (patterns.some((p) => samePattern(root, p, pattern))) throw new UserError("duplicate_pattern", `Already linked: ${pattern}`, { pattern });
			setPatterns(settings, [...patterns, pattern]);
			await writeSettings(projectPath, settings);
			return;
		}
		case "remove_pattern":
			if (!patterns.includes(change.pattern)) throw unknownPattern(change.pattern);
			if (patterns.length === 1) throw new UserError("last_pattern", "The project needs at least one pathPattern.");
			setPatterns(settings, patterns.filter((p) => p !== change.pattern));
			await writeSettings(projectPath, settings);
			return;
		case "add_locale": {
			const locale = canonicalLocale(change.locale);
			if (locales.some((l) => l.toLowerCase() === locale.toLowerCase())) throw new UserError("duplicate_locale", `The project already has ${locale}.`, { locale });
			for (const pattern of patterns) createMessageFile(resolvePattern(root, pattern, locale));
			settings["locales"] = [...locales, locale];
			await writeSettings(projectPath, settings);
			return;
		}
		case "remove_locale":
			if (!locales.includes(change.locale)) throw new UserError("unknown_locale", `Unknown language: ${change.locale}`, { locale: change.locale });
			if (change.locale === settings["baseLocale"]) throw new UserError("base_locale", "The base language can't be removed.", { locale: change.locale });
			settings["locales"] = locales.filter((l) => l !== change.locale);
			await writeSettings(projectPath, settings);
			if (change.deleteFiles) for (const pattern of patterns) deleteMessageFile(root, pattern, change.locale);
			return;
		case "create_file": {
			if (!patterns.includes(change.pattern)) throw unknownPattern(change.pattern);
			if (!locales.includes(change.locale)) throw new UserError("unknown_locale", `Unknown language: ${change.locale}`, { locale: change.locale });
			const file = resolvePattern(root, change.pattern, change.locale);
			if (fs.existsSync(file)) throw new UserError("file_exists", `${file} already exists.`, { path: file });
			createMessageFile(file);
			return;
		}
	}
}
/** Parses a SetupAction from a request body, or throws bad_request. */
function parseSetupAction(body) {
	const b = body ?? {};
	const str = (name) => {
		const value = b[name];
		if (typeof value !== "string" || value.trim() === "") throw new UserError("bad_request", `Expected a string ${name}.`);
		return value.trim();
	};
	switch (b["action"]) {
		case "add_pattern":
		case "remove_pattern": return {
			action: b["action"],
			pattern: str("pattern")
		};
		case "add_locale": return {
			action: "add_locale",
			locale: str("locale")
		};
		case "remove_locale": return {
			action: "remove_locale",
			locale: str("locale"),
			deleteFiles: b["deleteFiles"] === true
		};
		case "create_file": return {
			action: "create_file",
			pattern: str("pattern"),
			locale: str("locale")
		};
		default: throw new UserError("bad_request", "Unknown action.");
	}
}
/**
* Checks a pathPattern the way the message-format plugin does: it must contain
* {locale} and end with .json. Returns it relative to `root`, starting with ./
* or ../, with forward slashes.
*/
function normalizePattern(root, input) {
	const raw = input.trim().replaceAll("\\", "/").replaceAll("{languageTag}", "{locale}");
	if (!raw.includes("{locale}") || !raw.toLowerCase().endsWith(".json") || raw.split("{locale}").length > 2) throw new UserError("invalid_pattern", `A path pattern needs {locale} once and must end in .json: ${input}`, { pattern: input });
	let relative = path.isAbsolute(raw) ? path.relative(root, raw).replaceAll("\\", "/") : path.posix.normalize(raw);
	if (path.isAbsolute(relative)) return relative;
	if (!relative.startsWith("./") && !relative.startsWith("../")) relative = `./${relative}`;
	return relative;
}
function samePattern(root, a, b) {
	return resolvePattern(root, a, "\0") === resolvePattern(root, b, "\0");
}
/** BCP 47 in its canonical case, e.g. "pt-br" → "pt-BR". Throws invalid_locale. */
function canonicalLocale(input) {
	try {
		const [locale] = Intl.getCanonicalLocales(input.trim().replaceAll("_", "-"));
		if (locale) return locale;
	} catch {}
	throw new UserError("invalid_locale", `Not a language code: ${input}`, { locale: input });
}
function linkedFile(root, pattern, locale) {
	const file = resolvePattern(root, pattern, locale);
	const display = path.relative(root, file).split(path.sep).join("/");
	let raw;
	try {
		raw = fs.readFileSync(file, "utf8");
	} catch {
		return {
			locale,
			path: display,
			exists: false,
			keys: void 0
		};
	}
	try {
		return {
			locale,
			path: display,
			exists: true,
			keys: countMessages(JSON.parse(raw))
		};
	} catch {
		return {
			locale,
			path: display,
			exists: true,
			keys: void 0
		};
	}
}
/** Messages in a message file: string leaves and variant arrays, not $schema. */
function countMessages(value) {
	if (typeof value === "string" || Array.isArray(value)) return 1;
	if (!value || typeof value !== "object") return 0;
	let count = 0;
	for (const [key, child] of Object.entries(value)) if (key !== "$schema") count += countMessages(child);
	return count;
}
function createMessageFile(file) {
	if (fs.existsSync(file)) return;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${JSON.stringify({ $schema: MESSAGE_SCHEMA }, null, 2)}\n`);
}
/**
* Deletes a language's file for one pattern, and the language's folder if the
* pattern has one (./locales/{locale}/common.json) and it is left empty.
*/
function deleteMessageFile(root, pattern, locale) {
	const file = resolvePattern(root, pattern, locale);
	fs.rmSync(file, { force: true });
	const placeholder = pattern.search(/\{(locale|languageTag)\}/);
	const slash = placeholder === -1 ? -1 : pattern.indexOf("/", placeholder);
	if (slash === -1) return;
	const localeDir = resolvePattern(root, pattern.slice(0, slash), locale);
	for (let dir = path.dirname(file); dir.startsWith(localeDir); dir = path.dirname(dir)) try {
		fs.rmdirSync(dir);
	} catch {
		return;
	}
}
function setPatterns(settings, patterns) {
	settings["plugin.inlang.messageFormat"] = {
		...messageFormat(settings),
		pathPattern: patterns.length === 1 ? patterns[0] : patterns
	};
}
function requireSettings(projectPath) {
	const settings = readSettings(projectPath);
	if (!settings) throw new Error(`Could not read ${path.join(projectPath, "settings.json")}`);
	return settings;
}
function unknownPattern(pattern) {
	return new UserError("unknown_pattern", `Not linked: ${pattern}`, { pattern });
}
/** Writes settings.json in its current indentation, then lets the project's Prettier format it. */
async function writeSettings(projectPath, settings) {
	const file = path.join(projectPath, "settings.json");
	const previous = fs.readFileSync(file, "utf8");
	const indent = /^\{\r?\n(\s+)"/.exec(previous)?.[1] ?? "  ";
	fs.writeFileSync(file, `${JSON.stringify(settings, null, indent)}\n`);
	await formatWithProjectPrettier(file);
}
/**
* Looks below `root` for message files that aren't linked yet: files named
* after a language (messages/sv.json → ./messages/{locale}.json) and files in
* folders named after a language (locales/sv/app.json → ./locales/{locale}/app.json).
*/
function suggest(root, projectPath, linked, locales) {
	const groups = /* @__PURE__ */ new Map();
	const add = (pattern, locale) => {
		if (!groups.has(pattern)) groups.set(pattern, /* @__PURE__ */ new Set());
		groups.get(pattern).add(locale);
	};
	const rel = (p) => p.split(path.sep).join("/");
	let budget = 2e4;
	const walk = (dir, depth) => {
		let children;
		try {
			children = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const child of children) {
			if (--budget < 0) return;
			const full = path.join(dir, child.name);
			if (child.isDirectory()) {
				if (depth < 6 && !child.name.startsWith(".") && !SKIP_DIRS.has(child.name) && full !== projectPath && !child.name.endsWith(".inlang")) walk(full, depth + 1);
				continue;
			}
			if (!child.isFile() || !child.name.toLowerCase().endsWith(".json")) continue;
			const name = child.name.slice(0, -5);
			const folder = path.relative(root, dir);
			if (isLanguageCode(name)) add(`./${rel(path.join(folder, "{locale}.json"))}`, name);
			const parentName = path.basename(dir);
			if (dir !== root && isLanguageCode(parentName)) add(`./${rel(path.join(path.dirname(folder), "{locale}", child.name))}`, parentName);
		}
	};
	walk(root, 0);
	const known = new Set(locales.map((l) => l.toLowerCase()));
	return [...groups].map(([pattern, found]) => ({
		pattern: pattern.replace(/^\.\/\.\//, "./"),
		found: [...found].sort()
	})).filter(({ pattern, found }) => !linked.some((p) => samePattern(root, p, pattern)) && (found.length >= 2 || known.has(found[0].toLowerCase()))).map((s) => ({
		...s,
		score: s.found.filter((l) => known.has(l.toLowerCase())).length * 100 + s.found.length
	})).sort((a, b) => b.score - a.score || a.pattern.localeCompare(b.pattern)).slice(0, 12).map(({ pattern, found }) => ({
		pattern,
		found
	}));
}
var displayNames = new Intl.DisplayNames(["en"], {
	type: "language",
	fallback: "none"
});
/** "sv", "en-US", "pt_BR", "zh-Hant": a code Intl knows as a language. */
function isLanguageCode(name) {
	if (!/^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(name)) return false;
	try {
		const language = name.replaceAll("_", "-").split("-")[0];
		const known = displayNames.of(language);
		return known !== void 0 && known !== language;
	} catch {
		return false;
	}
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
		if (url.pathname === "/api/setup" && req.method === "GET") {
			sendJson(res, 200, readSetup(store.projectPath));
			return;
		}
		if (url.pathname === "/api/setup" && req.method === "POST") {
			const action = parseSetupAction(await readJson(req));
			await store.change(() => applySetup(store.projectPath, action));
			rewatch();
			sendJson(res, 200, {
				setup: readSetup(store.projectPath),
				revision: store.catalog.revision
			});
			broadcast("saved", { revision: store.catalog.revision });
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
