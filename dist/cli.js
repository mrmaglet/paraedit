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
/** Variable names: what Paraglide turns into an input property. */
var NAME$2 = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** Formatter names, e.g. number, datetime, icu:pound. */
var FUNCTION = /^[\p{L}_][\p{L}\p{N}_:.-]*$/u;
/** Option names, e.g. minimumFractionDigits, u:locale. */
var OPTION = /^[\p{L}_][\p{L}\p{N}_:.-]*$/u;
/** A malformed message. `code` and `text` let the UI show a translated explanation. */
var TextSyntaxError = class extends Error {
	code;
	text;
	constructor(code, text) {
		super(code === "unclosed" ? "A { has no matching }. Write \\{ for a literal brace." : code === "unopened" ? "A } has no matching {. Write \\} for a literal brace." : code === "invalid_variable" ? `${text} is not a valid variable name. Write \\{ for a literal brace.` : code === "invalid_expression" ? `${text} is not a valid placeholder. Write {name} or {name: function option=value}.` : `${text} is not valid markup. Write {#tag}…{/tag} or {#tag/}.`);
		this.code = code;
		this.text = text;
	}
};
function escapeText(value) {
	return value.replace(/[\\{}]/g, (c) => `\\${c}`);
}
/** Index of the `}` closing the placeholder opened at `open`, skipping |quoted| literals; -1 if none. */
function closingBrace(text, open) {
	let quoted = false;
	for (let i = open + 1; i < text.length; i++) {
		const c = text[i];
		if (quoted && c === "\\") {
			i++;
			continue;
		}
		if (c === "|") quoted = !quoted;
		else if (c === "{" && !quoted) return -1;
		else if (c === "}" && !quoted) return i;
	}
	return -1;
}
/** Reads a |quoted| literal starting at `at` (on the opening bar). */
function readQuoted(text, at) {
	let value = "";
	for (let i = at + 1; i < text.length; i++) {
		const c = text[i];
		if (c === "\\" && (text[i + 1] === "|" || text[i + 1] === "\\" || text[i + 1] === "}" || text[i + 1] === "{")) {
			value += text[i + 1];
			i++;
		} else if (c === "|") return {
			value,
			next: i + 1
		};
		else value += c;
	}
}
/** Options after a function or markup name: ` a=1 b=$x c=|two words|`. Undefined if malformed. */
function parseOptions(rest) {
	const options = [];
	const attributes = [];
	let standalone = false;
	let i = 0;
	const skip = () => {
		while (i < rest.length && /\s/.test(rest[i])) i++;
	};
	while (true) {
		skip();
		if (i >= rest.length) break;
		if (rest[i] === "/" && rest.slice(i + 1).trim() === "") {
			standalone = true;
			break;
		}
		const attribute = rest[i] === "@";
		if (attribute) i++;
		const name = /^[^\s=|{}$@/]+/.exec(rest.slice(i))?.[0];
		if (!name || !OPTION.test(name)) return void 0;
		i += name.length;
		skip();
		if (rest[i] !== "=") {
			if (!attribute) return void 0;
			attributes.push({
				name,
				value: true
			});
			continue;
		}
		i++;
		skip();
		let value;
		if (rest[i] === "|") {
			const quoted = readQuoted(rest, i);
			if (!quoted) return void 0;
			value = {
				type: "literal",
				value: quoted.value
			};
			i = quoted.next;
		} else {
			const token = /^[^\s|{}]+/.exec(rest.slice(i))?.[0];
			if (!token) return void 0;
			const bare = token.endsWith("/") && rest.slice(i + token.length).trim() === "" ? token.slice(0, -1) : token;
			if (token.startsWith("$")) {
				const ref = bare.slice(1);
				if (!NAME$2.test(ref)) return void 0;
				value = {
					type: "variable-reference",
					name: ref
				};
			} else {
				if (!bare) return void 0;
				value = {
					type: "literal",
					value: bare
				};
			}
			i += bare.length;
		}
		if (attribute) {
			if (value.type !== "literal") return void 0;
			attributes.push({
				name,
				value
			});
		} else options.push({
			name,
			value
		});
	}
	return {
		options,
		attributes,
		standalone
	};
}
/** One placeholder's inside (between the braces) as a pattern node. Throws TextSyntaxError. */
function parsePlaceholder(body) {
	const raw = `{${body}}`;
	const inner = body.trim();
	if (inner.startsWith("#") || inner.startsWith("/")) {
		const end = inner.startsWith("/");
		const name = /^[^\s=/@|{}]+/.exec(inner.slice(1))?.[0];
		if (!name || !FUNCTION.test(name)) throw new TextSyntaxError("invalid_markup", raw);
		const parsed = parseOptions(inner.slice(1 + name.length));
		if (!parsed || end && parsed.standalone) throw new TextSyntaxError("invalid_markup", raw);
		return {
			type: end ? "markup-end" : parsed.standalone ? "markup-standalone" : "markup-start",
			name,
			...parsed.options.length ? { options: parsed.options } : {},
			...parsed.attributes.length ? { attributes: parsed.attributes } : {}
		};
	}
	const annotated = /^\$?([^\s:|{}=$]+)\s*:\s*([^\s=|{}$]+)([\s\S]*)$/u.exec(inner);
	if (annotated) {
		const [, name, fn, rest] = annotated;
		if (!NAME$2.test(name)) throw new TextSyntaxError("invalid_variable", raw);
		if (!FUNCTION.test(fn)) throw new TextSyntaxError("invalid_expression", raw);
		if (rest && !/^\s/.test(rest)) throw new TextSyntaxError("invalid_expression", raw);
		const parsed = parseOptions(rest);
		if (!parsed || parsed.attributes.length || parsed.standalone) throw new TextSyntaxError("invalid_expression", raw);
		return {
			type: "expression",
			arg: {
				type: "variable-reference",
				name
			},
			annotation: {
				type: "function-reference",
				name: fn,
				options: parsed.options
			}
		};
	}
	const name = inner.startsWith("$") ? inner.slice(1) : inner;
	if (!NAME$2.test(name)) throw new TextSyntaxError("invalid_variable", raw);
	return {
		type: "expression",
		arg: {
			type: "variable-reference",
			name
		}
	};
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
			const end = closingBrace(text, i);
			if (end === -1) throw new TextSyntaxError("unclosed");
			const node = parsePlaceholder(text.slice(i + 1, end));
			flush();
			out.push(node);
			i = end;
		} else if (c === "}") throw new TextSyntaxError("unopened");
		else buffer += c;
	}
	flush();
	return out;
}
function optionLiteral(value) {
	return /^[^\s|\\{}$][^\s|\\{}]*$/.test(value) ? value : `|${escapeQuoted(value)}|`;
}
function escapeQuoted(value) {
	return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/}/g, "\\}");
}
function formatOption(option, markup = false) {
	if (option.value.type === "variable-reference") return `${option.name}=$${option.value.name}`;
	return `${option.name}=${markup ? `|${escapeQuoted(option.value.value)}|` : optionLiteral(option.value.value)}`;
}
function annotationToText(annotation) {
	return [annotation.name, ...annotation.options.map((o) => formatOption(o))].join(" ");
}
function nodeToText(node) {
	if (node.type === "text") return escapeText(String(node.value ?? ""));
	if (node.type === "expression") {
		const { arg, annotation } = node;
		const argText = arg?.type === "variable-reference" ? arg.name : `|${escapeQuoted(String(arg?.value ?? ""))}|`;
		return annotation ? `{${argText}: ${annotationToText({
			...annotation,
			options: annotation.options ?? []
		})}}` : `{${argText}}`;
	}
	if (node.type === "markup-start" || node.type === "markup-end" || node.type === "markup-standalone") {
		const markup = node;
		const meta = [...(markup.options ?? []).map((o) => formatOption(o, true)), ...(markup.attributes ?? []).map((a) => a.value === true ? `@${a.name}` : `@${a.name}=|${escapeQuoted(a.value.value)}|`)].join(" ");
		const prefix = node.type === "markup-end" ? "/" : "#";
		const body = meta ? `${markup.name} ${meta}` : markup.name;
		return node.type === "markup-standalone" ? `{${prefix}${body}/}` : `{${prefix}${body}}`;
	}
	return "{…}";
}
/** Pattern → editable text. */
function patternToText(pattern) {
	return pattern.map(nodeToText).join("");
}
/**
* True when paraglide-editor can write the pattern back as it is: everything the
* message-format plugin can serialize. Literal arguments (`{|x| :fn}`), which
* other plugins may create, can't be.
*/
function isEditablePattern(pattern) {
	return pattern.every((node) => {
		if (node.type === "text") return true;
		if (node.type === "expression") return node.arg?.type === "variable-reference";
		return node.type === "markup-start" || node.type === "markup-end" || node.type === "markup-standalone";
	});
}
/** Variable names a pattern reads (arguments and $options), in order of first appearance. */
function patternVariables(pattern) {
	const names = /* @__PURE__ */ new Set();
	for (const node of pattern) if (node.type === "expression") {
		const { arg, annotation } = node;
		if (arg?.type === "variable-reference" && arg.name) names.add(arg.name);
		for (const o of annotation?.options ?? []) if (o.value.type === "variable-reference") names.add(o.value.name);
	} else if (node.type.startsWith("markup")) {
		for (const o of node.options ?? []) if (o.value.type === "variable-reference") names.add(o.value.name);
	}
	return [...names];
}
/** Splits text into tokens without throwing: malformed placeholders become "error" tokens. */
function tokenize(text) {
	const tokens = [];
	let buffer = "";
	let bufferStart = 0;
	const flush = (at) => {
		if (buffer) tokens.push({
			kind: "text",
			raw: buffer,
			start: bufferStart
		});
		buffer = "";
		bufferStart = at;
	};
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === "\\" && (text[i + 1] === "{" || text[i + 1] === "}" || text[i + 1] === "\\")) {
			flush(i);
			tokens.push({
				kind: "escape",
				raw: text.slice(i, i + 2),
				start: i
			});
			i++;
			bufferStart = i + 1;
		} else if (c === "{") {
			flush(i);
			const end = closingBrace(text, i);
			if (end === -1) {
				const next = text.indexOf("{", i + 1);
				const stop = next === -1 ? text.length : next;
				tokens.push({
					kind: "error",
					raw: text.slice(i, stop),
					start: i,
					code: "unclosed"
				});
				i = stop - 1;
			} else {
				const raw = text.slice(i, end + 1);
				try {
					const node = parsePlaceholder(text.slice(i + 1, end));
					tokens.push(node.type === "expression" ? {
						kind: "expression",
						raw,
						start: i,
						node
					} : {
						kind: "markup",
						raw,
						start: i,
						node
					});
				} catch (e) {
					tokens.push({
						kind: "error",
						raw,
						start: i,
						code: e instanceof TextSyntaxError ? e.code : "invalid_expression"
					});
				}
				i = end;
			}
			bufferStart = i + 1;
		} else if (c === "}") {
			flush(i);
			tokens.push({
				kind: "error",
				raw: "}",
				start: i,
				code: "unopened"
			});
			bufferStart = i + 1;
		} else {
			if (!buffer) bufferStart = i;
			buffer += c;
		}
	}
	flush(text.length);
	return tokens;
}
// src/shared/message.ts
var CATEGORY_ORDER = [
	"zero",
	"one",
	"two",
	"few",
	"many",
	"other"
];
function localOf(name, declarations) {
	const d = declarations.find((d) => d.name === name && d.type === "local-variable");
	return d?.type === "local-variable" ? d : void 0;
}
/** How a selector picks: follows derived variables back to the input they read. */
function selectorInfo(name, declarations) {
	let current = name;
	let plural;
	const seen = /* @__PURE__ */ new Set();
	while (!seen.has(current)) {
		seen.add(current);
		const local = localOf(current, declarations);
		if (!local) {
			if (plural) return {
				name,
				kind: plural.ordinal ? "ordinal" : "plural",
				input: current,
				offset: plural.offset
			};
			return {
				name,
				kind: "value",
				input: current,
				offset: 0
			};
		}
		const { arg, annotation } = local.value;
		if (arg.type !== "variable-reference") break;
		if (annotation?.name === "plural" && !plural) {
			const option = (o) => {
				const v = annotation.options.find((x) => x.name === o)?.value;
				return v?.type === "literal" ? v.value : void 0;
			};
			plural = {
				ordinal: option("type") === "ordinal",
				offset: Number(option("offset") ?? 0) || 0
			};
		} else if (annotation) return {
			name,
			kind: "other",
			input: arg.name,
			offset: 0
		};
		current = arg.name;
	}
	return {
		name,
		kind: "other",
		input: void 0,
		offset: 0
	};
}
/** The input variables a variable depends on, through derived variables and $options. */
function inputsOf(name, declarations, seen = /* @__PURE__ */ new Set()) {
	if (seen.has(name)) return [];
	seen.add(name);
	const local = localOf(name, declarations);
	if (!local) return [name];
	const refs = [];
	if (local.value.arg.type === "variable-reference") refs.push(local.value.arg.name);
	for (const o of local.value.annotation?.options ?? []) if (o.value.type === "variable-reference") refs.push(o.value.name);
	return [...new Set(refs.flatMap((r) => inputsOf(r, declarations, seen)))];
}
/** Input variables a message reads: in its texts, its selectors, and the derived variables those use. */
function draftVariables(draft, declarations) {
	const names = /* @__PURE__ */ new Set();
	const add = (n) => inputsOf(n, declarations).forEach((i) => names.add(i));
	const texts = draft.variants ? draft.variants.map((v) => v.text) : [draft.text ?? ""];
	for (const text of texts) try {
		patternVariables(textToPattern(text)).forEach(add);
	} catch {
		for (const t of tokenize(text)) if (t.kind === "expression") patternVariables([t.node]).forEach(add);
	}
	for (const s of draft.selectors ?? []) add(s);
	return [...names];
}
/** Every variable name a message refers to directly: in texts, $options and selectors. */
function directReferences(draft) {
	const names = new Set(draft.selectors);
	for (const v of draft.variants) try {
		patternVariables(textToPattern(v.text)).forEach((n) => names.add(n));
	} catch {}
	return [...names];
}
/**
* The declarations a set of messages needs: the given ones, plus an input for
* every name used but not declared, minus the variables nothing uses any more.
* (A stale derived variable makes the plugin write every language as a variant
* array; a stale input stays a required argument of the message function.)
*/
function settleDeclarations(declarations, messages) {
	const used = /* @__PURE__ */ new Set();
	const visit = (name) => {
		if (used.has(name)) return;
		used.add(name);
		const local = localOf(name, declarations);
		if (!local) return;
		if (local.value.arg.type === "variable-reference") visit(local.value.arg.name);
		for (const o of local.value.annotation?.options ?? []) if (o.value.type === "variable-reference") visit(o.value.name);
	};
	for (const m of messages) directReferences(m).forEach(visit);
	const kept = declarations.filter((d) => used.has(d.name));
	const declared = new Set(kept.map((d) => d.name));
	const added = [...used].filter((n) => !declared.has(n)).map((name) => ({
		type: "input-variable",
		name
	}));
	return [...kept, ...added];
}
/**
* True for the variant used when nothing else matches: `*` on every selector.
* "other" counts too: it is the plural category every language has, and files
* often write `countPlural=other` for the fallback.
*/
function isFallback(variant, selectors) {
	return selectors.every((s) => {
		const value = variant.match[s] ?? "*";
		return value === "*" || value === "other";
	});
}
/** Display order: exact values first, then plural categories in CLDR order, then the fallback. */
function sortVariants(variants, selectors, declarations) {
	const kinds = selectors.map((s) => selectorInfo(s, declarations).kind);
	const rank = (v) => selectors.map((s, i) => {
		const value = v.match[s] ?? "*";
		if (value === "*") return 100;
		const k = kinds[i];
		if (k === "plural" || k === "ordinal") {
			const at = CATEGORY_ORDER.indexOf(value);
			return at === -1 ? 0 : 10 + at;
		}
		return 0;
	});
	return variants.map((variant, index) => ({
		variant,
		index,
		rank: rank(variant)
	})).sort((a, b) => {
		for (let i = 0; i < selectors.length; i++) {
			const d = a.rank[i] - b.rank[i];
			if (d) return d;
		}
		return a.index - b.index;
	}).map((x) => x.variant);
}
/** The variant that stands for the message: the fallback, else the first. */
function representative(variants, selectors) {
	return variants.find((v) => isFallback(v, selectors)) ?? variants[0];
}
/** A plain message as a draft. */
function plainDraft(text) {
	return {
		selectors: [],
		variants: [{
			match: {},
			text
		}]
	};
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
		console.warn(`paraglide-editor: could not run Prettier on ${file}: ${String(error)}`);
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
// src/shared/create.ts
/** One level of a key: letters, digits, _ and -. */
var SEGMENT = /^[\p{L}\p{N}_-]+$/u;
function indexKeys(keys) {
	const index = {
		keys: new Set(keys),
		folders: /* @__PURE__ */ new Map()
	};
	for (const key of index.keys) for (let at = key.indexOf("."); at !== -1; at = key.indexOf(".", at + 1)) {
		const path = key.slice(0, at);
		index.folders.set(path, (index.folders.get(path) ?? 0) + 1);
	}
	return index;
}
function checkKey(key, index) {
	const names = key.split(".");
	const levels = names.map((name, i) => {
		const path = names.slice(0, i + 1).join(".");
		return {
			name,
			path,
			exists: index.folders.has(path) || index.keys.has(path)
		};
	});
	let error;
	const bad = names.find((n) => n !== "" && (!SEGMENT.test(n) || n === "__proto__"));
	if (key === "") error = { code: "empty" };
	else if (bad !== void 0) error = {
		code: "invalid_level",
		level: bad
	};
	else if (names.includes("")) error = { code: "empty_level" };
	else if (index.keys.has(key)) error = { code: "exists" };
	const underText = levels.slice(0, -1).findLast((l) => index.keys.has(l.path))?.path;
	return {
		error,
		levels,
		underText,
		overFolder: index.folders.get(key) ?? 0
	};
}
// src/shared/json.ts
/**
* Finds a message in a message file and returns it exactly as it is written there:
* the property with its name, in the file's own formatting, moved to the left margin.
* The key's levels can be nested, dotted names, or a mix of both.
*/
function findMessage(json, key) {
	try {
		JSON.parse(json);
	} catch {
		return;
	}
	let at = 0;
	let found;
	const space = () => {
		while (/\s/.test(json[at] ?? "")) at++;
	};
	const string = () => {
		const start = at++;
		while (json[at] !== "\"") at += json[at] === "\\" ? 2 : 1;
		return JSON.parse(json.slice(start, ++at));
	};
	/** Moves past a value. `path` is its dotted key; undefined inside a message's own structure. */
	const value = (path) => {
		space();
		const open = json[at];
		if (open === "\"") string();
		else if (open === "{" || open === "[") {
			const close = open === "{" ? "}" : "]";
			at++;
			space();
			while (json[at] !== close) {
				if (open === "[") value(void 0);
				else {
					const start = at;
					const name = string();
					space();
					at++;
					space();
					const child = path === void 0 ? void 0 : path ? `${path}.${name}` : name;
					const folder = json[at] === "{";
					value(child);
					if (child === key && !folder) found = {
						start,
						end: at
					};
				}
				space();
				if (json[at] === ",") at++;
				space();
			}
			at++;
		} else while (/[^\s,\]}]/.test(json[at] ?? " ")) at++;
	};
	value("");
	if (!found) return void 0;
	const before = json.slice(0, found.start);
	const indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))[0];
	return {
		text: json.slice(found.start, found.end).split(/\r?\n/).map((line, i) => i > 0 && line.startsWith(indent) ? line.slice(indent.length) : line).join("\n"),
		line: before.split("\n").length
	};
}
var Stop = class extends Error {
	error;
	constructor(error) {
		super(error.reason);
		this.error = error;
	}
};
/** Parses JSON as JSON.parse does (RFC 8259), but says where and why it fails, and keeps each value's place. */
function parseJson(text) {
	let at = 0;
	const fail = (reason, where = at) => {
		throw new Stop({
			reason,
			at: where,
			...where < text.length ? { found: [...text.slice(where, where + 2)][0] } : {}
		});
	};
	const space = () => {
		while (at < text.length) {
			const c = text[at];
			if (c === " " || c === "	" || c === "\n" || c === "\r") at++;
			else if (c === "/" && (text[at + 1] === "/" || text[at + 1] === "*")) fail("comment");
			else break;
		}
	};
	/** What a stray character most likely is. */
	const unexpected = () => {
		if (at >= text.length) fail("unexpected_end");
		const c = text[at];
		if (c === "'") fail("single_quotes");
		if (c === "/" && (text[at + 1] === "/" || text[at + 1] === "*")) fail("comment");
		return fail("unexpected_character");
	};
	const string = () => {
		const start = at++;
		let value = "";
		while (true) {
			if (at >= text.length) fail("unterminated_string", start);
			const c = text[at];
			if (c === "\"") {
				at++;
				return value;
			}
			if (c === "\n" || c === "\r") fail("unterminated_string", start);
			if (c < " ") fail("control_character");
			if (c === "\\") {
				const e = text[at + 1];
				const simple = {
					"\"": "\"",
					"\\": "\\",
					"/": "/",
					b: "\b",
					f: "\f",
					n: "\n",
					r: "\r",
					t: "	"
				};
				if (e !== void 0 && simple[e] !== void 0) {
					value += simple[e];
					at += 2;
				} else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) {
					value += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16));
					at += 6;
				} else fail("invalid_escape");
				continue;
			}
			value += c;
			at++;
		}
	};
	const value = () => {
		space();
		const start = at;
		const c = text[at];
		if (c === "{") {
			at++;
			const properties = [];
			let lastComma = at;
			space();
			if (text[at] === "}") {
				at++;
				return {
					type: "object",
					start,
					end: at,
					properties
				};
			}
			while (true) {
				space();
				if (text[at] === "}") fail("trailing_comma", lastComma);
				if (text[at] !== "\"") {
					if (text[at] === "'") fail("single_quotes");
					if (/[\p{L}_$]/u.test(text[at] ?? "")) fail("unquoted_key");
					unexpected();
				}
				const keyAt = at;
				const key = string();
				space();
				if (text[at] !== ":") {
					if (at >= text.length) fail("unexpected_end");
					fail("missing_colon");
				}
				at++;
				properties.push({
					key,
					keyAt,
					value: value()
				});
				space();
				if (text[at] === ",") {
					lastComma = at++;
					continue;
				}
				if (text[at] === "}") {
					at++;
					return {
						type: "object",
						start,
						end: at,
						properties
					};
				}
				if (at >= text.length) fail("unexpected_end");
				if (text[at] === "\"") fail("missing_comma");
				unexpected();
			}
		}
		if (c === "[") {
			at++;
			const items = [];
			let lastComma = at;
			space();
			if (text[at] === "]") {
				at++;
				return {
					type: "array",
					start,
					end: at,
					items
				};
			}
			while (true) {
				space();
				if (text[at] === "]") fail("trailing_comma", lastComma);
				items.push(value());
				space();
				if (text[at] === ",") {
					lastComma = at++;
					continue;
				}
				if (text[at] === "]") {
					at++;
					return {
						type: "array",
						start,
						end: at,
						items
					};
				}
				if (at >= text.length) fail("unexpected_end");
				if (/["{[\d-]|t|f|n/.test(text[at])) fail("missing_comma");
				unexpected();
			}
		}
		if (c === "\"") return {
			type: "string",
			start,
			value: string(),
			end: at
		};
		const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at, at + 400));
		if (c === "-" || c !== void 0 && c >= "0" && c <= "9") {
			if (!number) fail("invalid_number");
			const after = text[at + number[0].length];
			if (after !== void 0 && /[\d.eE]/.test(after)) fail("invalid_number");
			at += number[0].length;
			return {
				type: "number",
				start,
				end: at,
				value: Number(number[0])
			};
		}
		for (const [word, node] of [
			["true", {
				type: "boolean",
				value: true
			}],
			["false", {
				type: "boolean",
				value: false
			}],
			["null", {
				type: "null",
				value: null
			}]
		]) if (text.startsWith(word, at)) {
			at += word.length;
			return {
				...node,
				start,
				end: at
			};
		}
		return unexpected();
	};
	try {
		if (text.startsWith("﻿")) fail("bom", 0);
		if (text.trim() === "") fail("empty", 0);
		const root = value();
		space();
		if (at < text.length) fail("extra_content");
		return {
			ok: true,
			value: root
		};
	} catch (e) {
		if (e instanceof Stop) return {
			ok: false,
			error: e.error
		};
		throw e;
	}
}
/** Line and column (1-based, counted in characters) of an offset. */
function positionOf(text, offset) {
	let line = 1;
	let lineStart = 0;
	for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
		line++;
		lineStart = i + 1;
	}
	return {
		offset,
		line,
		column: [...text.slice(lineStart, offset)].length + 1
	};
}
// src/shared/check.ts
var SEVERITY_OF = {
	json_syntax: "error",
	not_object: "error",
	settings_syntax: "error",
	settings_base_locale: "error",
	load_error: "error",
	duplicate_key: "warning",
	invalid_value: "error",
	array_value: "info",
	extra_items: "warning",
	no_variants: "error",
	invalid_declaration: "error",
	invalid_match: "warning",
	match_not_selector: "warning",
	unclosed: "error",
	unopened: "error",
	invalid_variable: "error",
	invalid_expression: "error",
	invalid_markup: "error",
	empty_placeholder: "error",
	double_braces: "error",
	icu_syntax: "error",
	unbalanced_markup: "warning",
	encoding: "warning",
	unused_input: "warning",
	unused_local: "warning"
};
var NAME$1 = /^[\p{L}_][\p{L}\p{N}_]*$/u;
function checkProject(input) {
	const issues = [];
	const files = [];
	for (const error of input.loadErrors ?? []) issues.push(issue("load_error", {
		file: "",
		params: { detail: error }
	}));
	if (input.settings) {
		const { file, content } = input.settings;
		if (content !== null) {
			const parsed = parseJson(content);
			if (!parsed.ok) issues.push({
				...issue("settings_syntax", {
					file,
					params: { reason: parsed.error.reason }
				}),
				...where(content, parsed.error.at),
				...found(parsed.error.found)
			});
			else if (!input.locales.includes(input.baseLocale)) issues.push(issue("settings_base_locale", {
				file,
				params: { locale: input.baseLocale }
			}));
		}
	}
	const read = [];
	for (const file of input.files) {
		const result = file.content === null ? void 0 : readFile(file, file.content, issues);
		files.push({
			file: file.file,
			locale: file.locale,
			pattern: file.pattern,
			exists: file.content !== null,
			valid: result !== void 0,
			keys: result?.size ?? 0
		});
		if (result) read.push({
			file,
			content: file.content,
			messages: result
		});
	}
	if (files.every((f) => !f.exists || f.valid)) checkUnused(read, input.baseLocale, issues);
	return {
		baseLocale: input.baseLocale,
		locales: input.locales,
		files,
		issues: sortIssues(issues)
	};
}
function issue(code, rest) {
	return {
		severity: SEVERITY_OF[code],
		code,
		...rest
	};
}
/** Line, column and the line itself at an offset. */
function where(content, offset) {
	const { line, column } = positionOf(content, offset);
	const text = content.split(/\r?\n/)[line - 1] ?? "";
	return {
		line,
		column,
		source: text.length > 300 ? `${text.slice(0, 300)}…` : text
	};
}
function found(character) {
	return character === void 0 ? {} : { excerpt: JSON.stringify(character) };
}
/** The messages of a file by key; undefined if it can't be read as messages. */
function readFile(file, content, issues) {
	const base = {
		file: file.file,
		locale: file.locale
	};
	const parsed = parseJson(content);
	if (!parsed.ok) {
		const reason = parsed.error.reason;
		issues.push({
			...issue("json_syntax", {
				...base,
				params: { reason }
			}),
			...where(content, parsed.error.at),
			...found(parsed.error.found)
		});
		return;
	}
	if (parsed.value.type !== "object") {
		issues.push({
			...issue("not_object", base),
			...where(content, parsed.value.start)
		});
		return;
	}
	const messages = /* @__PURE__ */ new Map();
	const at = (offset) => where(content, offset);
	const report = (code, offset, rest = {}) => issues.push({
		...issue(code, {
			...base,
			...rest
		}),
		...at(offset)
	});
	/** Names written twice in one object: JSON.parse keeps the last. */
	const duplicates = (node, path) => {
		const seen = /* @__PURE__ */ new Set();
		for (const p of node.properties) {
			if (seen.has(p.key)) report("duplicate_key", p.keyAt, {
				key: path ? `${path}.${p.key}` : p.key,
				params: { name: p.key }
			});
			seen.add(p.key);
		}
	};
	duplicates(parsed.value, "");
	const add = (key, keyAt, message) => {
		if (messages.has(key)) report("duplicate_key", keyAt, {
			key,
			params: { name: key }
		});
		messages.set(key, {
			key,
			at: keyAt,
			...message
		});
	};
	const visit = (key, keyAt, node) => {
		if (node.type === "string") add(key, keyAt, {
			selectors: [],
			variants: [{
				match: {},
				text: node.value,
				node
			}],
			declarations: [],
			complex: false
		});
		else if (node.type === "object" && node.properties.length > 0) {
			duplicates(node, key);
			for (const p of lastOfEach(node.properties)) visit(`${key}.${p.key}`, p.keyAt, p.value);
		} else if (node.type === "array" && node.items.length > 0 && isComplex(node.items[0])) {
			const message = readComplex(key, keyAt, node, report);
			if (message) add(key, keyAt, message);
		} else if (node.type === "array" && node.items.length > 0) {
			report("array_value", keyAt, { key });
			node.items.forEach((item, i) => {
				if (item.type !== "null") visit(`${key}.${i}`, item.start, item);
			});
		} else report("invalid_value", node.start, {
			key,
			params: { type: describeValue(node) }
		});
	};
	for (const p of lastOfEach(parsed.value.properties)) {
		if (p.key === "$schema") continue;
		visit(p.key, p.keyAt, p.value);
	}
	for (const message of messages.values()) checkMessage(message, content, base, issues);
	return messages;
}
/** The properties JSON.parse keeps: the last of each name. */
function lastOfEach(properties) {
	return properties.filter((p, i) => !properties.slice(i + 1).some((later) => later.key === p.key));
}
function describeValue(node) {
	if (node.type === "object") return "{}";
	if (node.type === "array") return "[]";
	return node.type === "null" ? "null" : String(node.value);
}
/** An array whose first item is an object with declarations, selectors or match, as the plugin decides. */
function isComplex(node) {
	if (node.type !== "object") return false;
	const prop = (name) => node.properties.find((p) => p.key === name)?.value;
	const match = prop("match");
	const declarations = prop("declarations");
	const selectors = prop("selectors");
	if (!match && !declarations && !selectors) return false;
	return (!match || match.type === "object") && (!declarations || declarations.type === "array") && (!selectors || selectors.type === "array");
}
function readComplex(key, keyAt, node, report) {
	const first = node.items[0];
	if (node.items.length > 1) report("extra_items", node.items[1].start, {
		key,
		params: { count: String(node.items.length - 1) }
	});
	const prop = (name) => first.properties.find((p) => p.key === name)?.value;
	const declarations = [];
	let unreadable = false;
	const declarationsNode = prop("declarations");
	if (declarationsNode?.type === "array") for (const item of declarationsNode.items) {
		const parsed = item.type === "string" ? parseDeclaration(item.value) : void 0;
		if (!parsed) {
			report("invalid_declaration", item.start, {
				key,
				excerpt: item.type === "string" ? item.value : describeValue(item)
			});
			unreadable = true;
			continue;
		}
		if (!declarations.some((d) => d.name === parsed.name)) declarations.push(parsed);
	}
	const selectors = [];
	const selectorsNode = prop("selectors");
	if (selectorsNode?.type === "array") for (const item of selectorsNode.items) if (item.type === "string" && NAME$1.test(item.value)) selectors.push(item.value);
	else report("invalid_declaration", item.start, {
		key,
		excerpt: item.type === "string" ? item.value : describeValue(item)
	});
	const variants = [];
	const matchNode = prop("match");
	const entries = [];
	const flatten = (name, at, value) => {
		if (value.type === "object" && value.properties.length > 0) value.properties.forEach((p) => flatten(`${name}.${p.key}`, p.keyAt, p.value));
		else entries.push({
			name,
			at,
			value
		});
	};
	if (matchNode?.type === "object") matchNode.properties.forEach((p) => flatten(p.key, p.keyAt, p.value));
	if (entries.length === 0) {
		report("no_variants", first.start, { key });
		return;
	}
	const listed = selectorsNode?.type === "array";
	for (const entry of entries) {
		if (entry.value.type !== "string") {
			report("invalid_value", entry.value.start, {
				key,
				variant: entry.name,
				params: { type: describeValue(entry.value) }
			});
			continue;
		}
		const match = {};
		let broken = false;
		for (const part of entry.name.split(",")) {
			const [name, value, ...rest] = part.split("=").map((s) => s.trim());
			if (!name || !value || rest.length) {
				report("invalid_match", entry.at, {
					key,
					variant: entry.name,
					excerpt: part.trim()
				});
				broken = true;
				continue;
			}
			if (listed && !selectors.includes(name)) {
				report("match_not_selector", entry.at, {
					key,
					variant: entry.name,
					params: { name }
				});
				if (value === "*") continue;
			}
			if (!selectors.includes(name)) selectors.push(name);
			match[name] = value;
		}
		if (!broken) variants.push({
			match,
			text: entry.value.value,
			node: entry.value
		});
	}
	if (variants.length === 0) return void 0;
	return {
		selectors,
		variants,
		declarations,
		complex: true,
		unreadable
	};
}
/** A declaration as the plugin reads it: "input count", "local countPlural = count: plural type=ordinal". */
function parseDeclaration(value) {
	if (value.startsWith("input")) {
		const name = value.slice(6).trim();
		return /^input\s/.test(value) && NAME$1.test(name) ? {
			type: "input-variable",
			name
		} : void 0;
	}
	const match = /^local\s+([^\s=:]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s=:"]+))\s*(?::\s*([^\s=:]+)(.*))?$/.exec(value);
	if (!match) return void 0;
	const [, name, literal, ref, fn, rest] = match;
	if (!name || !NAME$1.test(name) || ref !== void 0 && !NAME$1.test(ref)) return void 0;
	const options = [...(rest ?? "").matchAll(/(\w+)\s*=\s*(\S+)/g)].map(([, n, v]) => ({
		name: n,
		value: v.startsWith("$") && v.length > 1 ? {
			type: "variable-reference",
			name: v.slice(1)
		} : {
			type: "literal",
			value: v
		}
	}));
	if ((rest ?? "").trim() && options.length === 0) return void 0;
	return {
		type: "local-variable",
		name,
		value: {
			type: "expression",
			arg: literal !== void 0 ? {
				type: "literal",
				value: literal.replace(/\\(.)/g, "$1")
			} : {
				type: "variable-reference",
				name: ref
			},
			...fn ? { annotation: {
				type: "function-reference",
				name: fn.trim(),
				options
			} } : {}
		}
	};
}
var ICU = /\{\s*[\p{L}_][\p{L}\p{N}_]*\s*,\s*(?:plural|select|selectordinal|number|date|time)\b/u;
var DOUBLE = /\{\{\s*[^{}]*\}\}/;
var MOJIBAKE = /�|Ã[\u0080-¿]|â€[\u0080-¿‘-„™]/;
function checkMessage(message, content, base, issues) {
	const { key } = message;
	const variantName = (v) => message.complex ? Object.entries(v.match).map(([s, value]) => `${s}=${value}`).join(", ") : void 0;
	for (const v of message.variants) {
		const variant = variantName(v);
		/** An issue at a place in the text, mapped to its place in the file. */
		const push = (code, index, rest = {}) => issues.push({
			...issue(code, {
				...base,
				key,
				...variant ? { variant } : {},
				...rest
			}),
			...where(content, fileOffset(content, v.node, index))
		});
		const text = v.text;
		if (text.trim() === "") continue;
		const icu = ICU.exec(text);
		const double = DOUBLE.exec(text);
		if (icu) push("icu_syntax", icu.index, { excerpt: text.slice(icu.index, icu.index + 40) });
		else if (double) push("double_braces", double.index, {
			excerpt: double[0],
			params: { name: double[0].replace(/[{}\s]/g, "") }
		});
		else {
			const stack = [];
			for (const t of tokenize(text)) if (t.kind === "error") {
				if (/^\{\s*\}$/.test(t.raw)) push("empty_placeholder", t.start, { excerpt: t.raw });
				else push(t.code, t.start, { excerpt: t.raw.length > 60 ? `${t.raw.slice(0, 60)}…` : t.raw });
			} else if (t.kind === "markup") {
				const node = t.node;
				if (node.type === "markup-start") stack.push({
					name: node.name,
					start: t.start
				});
				else if (node.type === "markup-end") {
					if (stack.at(-1)?.name === node.name) stack.pop();
					else push("unbalanced_markup", t.start, {
						excerpt: t.raw,
						params: { name: node.name }
					});
				}
			}
			for (const open of stack) push("unbalanced_markup", open.start, {
				excerpt: `{#${open.name}}`,
				params: { name: open.name }
			});
		}
		const mojibake = MOJIBAKE.exec(text);
		if (mojibake) push("encoding", mojibake.index, { excerpt: text.slice(Math.max(0, mojibake.index - 10), mojibake.index + 12) });
	}
}
/**
* Declarations no language of the key uses. The plugin joins them from every
* file, so one is unused only when every language's message leaves it out; it
* is reported once, in the base language's file if that declares it.
*/
function checkUnused(read, baseLocale, issues) {
	const byKey = /* @__PURE__ */ new Map();
	for (const r of read) for (const message of r.messages.values()) {
		const list = byKey.get(message.key) ?? [];
		list.push({
			read: r,
			message
		});
		byKey.set(message.key, list);
	}
	for (const [key, found] of byKey) {
		if (found.some(({ message }) => message.unreadable)) continue;
		const declarations = [];
		for (const { message } of found) for (const d of message.declarations) if (!declarations.some((e) => e.name === d.name)) declarations.push(d);
		const used = usedNames(found.map(({ message }) => message), declarations);
		for (const d of declarations) {
			if (used.has(d.name)) continue;
			const declaring = found.filter(({ message }) => message.declarations.some((e) => e.name === d.name));
			const at = declaring.find(({ read: r }) => r.file.locale === baseLocale) ?? declaring[0];
			const { file, content } = at.read;
			issues.push({
				...issue(d.type === "input-variable" ? "unused_input" : "unused_local", {
					file: file.file,
					locale: file.locale,
					key,
					params: { name: d.name }
				}),
				...where(content, at.message.at)
			});
		}
	}
}
/** Every variable the messages reach: from their selectors and texts, through derived variables. */
function usedNames(messages, declarations) {
	const used = /* @__PURE__ */ new Set();
	const visit = (name) => {
		if (used.has(name)) return;
		used.add(name);
		const local = declarations.find((d) => d.name === name && d.type === "local-variable");
		if (local?.type !== "local-variable") return;
		if (local.value.arg.type === "variable-reference") visit(local.value.arg.name);
		for (const o of local.value.annotation?.options ?? []) if (o.value.type === "variable-reference") visit(o.value.name);
	};
	for (const message of messages) {
		message.selectors.forEach(visit);
		for (const v of message.variants) for (const t of tokenize(v.text)) if (t.kind === "expression" || t.kind === "markup") patternVariables([t.node]).forEach(visit);
	}
	return used;
}
/** Where a character of a string's value is in the file, counting the escapes it is written with. */
function fileOffset(content, node, index) {
	let raw = node.start + 1;
	for (let decoded = 0; decoded < index && raw < node.end - 1; decoded++) raw += content[raw] !== "\\" ? 1 : content[raw + 1] === "u" ? 6 : 2;
	return raw;
}
var RANK = {
	error: 0,
	warning: 1,
	info: 2
};
function sortIssues(issues) {
	return issues.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER) || (a.column ?? 0) - (b.column ?? 0) || RANK[a.severity] - RANK[b.severity] || (a.key ?? "").localeCompare(b.key ?? ""));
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
	/** Called when changes made by others were read from disk, once the catalog has them. */
	onReload;
	#sources = [];
	/** Which source holds each key, and which holds each of its locales' messages. */
	#owners = /* @__PURE__ */ new Map();
	#catalog;
	#revision = 0;
	#queue = Promise.resolve();
	/** File contents as paraglide-editor last read or wrote them, to tell our own writes from others'. */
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
	/** Reads everything from disk again, changed or not. */
	reload() {
		return this.#enqueue(async () => {
			await this.#loadChanges();
			this.onReload?.();
		});
	}
	/** Reloads if a watched file differs from what paraglide-editor last saw. Resolves true if it reloaded. */
	reloadIfChanged() {
		return this.#enqueue(async () => {
			if (this.#snapshotMatchesDisk()) return false;
			await this.#loadChanges();
			this.onReload?.();
			return true;
		});
	}
	/** A key's message in each language, as it is written in the files. Empty if the files aren't known (other plugins). */
	snippets(key) {
		const owner = this.#owners.get(key);
		if (!owner) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });
		const root = path.dirname(this.projectPath);
		const out = {};
		for (const locale of this.catalog.locales) {
			const pattern = this.#sources[owner.locales.get(locale) ?? owner.key]?.pattern;
			if (!pattern) continue;
			const file = resolvePattern(root, pattern, locale);
			out[locale] = {
				file: path.relative(root, file).split(path.sep).join("/"),
				...findMessage(this.#snapshot.get(file) ?? "", key)
			};
		}
		return out;
	}
	/** Checks the message files as they are on disk now (see shared/check.ts). */
	check() {
		return this.#enqueue(async () => {
			const root = path.dirname(this.projectPath);
			const relative = (file) => path.relative(root, file).split(path.sep).join("/");
			const settingsFile = path.join(this.projectPath, "settings.json");
			const settings = readSettings(this.projectPath);
			const catalog = this.#catalog;
			const baseLocale = typeof settings?.["baseLocale"] === "string" ? settings["baseLocale"] : catalog?.baseLocale ?? "";
			const locales = settings ? settingsLocales(settings) : catalog?.locales ?? [];
			return {
				...checkProject({
					baseLocale,
					locales,
					files: (settings ? pathPatterns(settings) : []).flatMap((pattern) => locales.map((locale) => {
						const file = resolvePattern(root, pattern, locale);
						return {
							file: relative(file),
							locale,
							pattern,
							content: readOrNull(file)
						};
					})),
					settings: {
						file: relative(settingsFile),
						content: readOrNull(settingsFile)
					},
					loadErrors: catalog?.errors ?? []
				}),
				projectPath: this.projectPath,
				checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
				revision: catalog?.revision ?? 0
			};
		});
	}
	save(request) {
		return this.#enqueue(() => this.#onLatest(() => this.#save(request)));
	}
	/** Takes away declarations no language uses (see #removeUnused). */
	removeUnused(request) {
		return this.#enqueue(() => this.#onLatest(() => this.#removeUnused(request)));
	}
	/** Creates keys: all of them, or (on any problem) none. */
	create(request) {
		return this.#enqueue(() => this.#onLatest(() => this.#create(request)));
	}
	/** Gives keys new names (a folder is every key below it), all of them or none. */
	rename(request) {
		return this.#enqueue(() => this.#onLatest(() => this.#rename(request)));
	}
	/** Takes keys away from every language, all of them or none. */
	removeKeys(request) {
		return this.#enqueue(() => this.#onLatest(() => this.#removeKeys(request)));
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
	/**
	* Runs a write on top of what is on disk. A save writes whole files from memory, so a change
	* made by others that the watcher hasn't reported yet would otherwise be overwritten.
	*/
	async #onLatest(write) {
		if (this.#snapshotMatchesDisk()) return write();
		await this.#loadChanges();
		try {
			return await write();
		} finally {
			this.onReload?.();
		}
	}
	/** Loads files others may have changed, and may have left unreadable (half-written, or with a conflict from git). */
	async #loadChanges() {
		try {
			await this.#load();
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new UserError("reload_failed", `Could not reload the project: ${detail}`, { detail });
		}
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
				const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paraglide-editor-"));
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
	async #save(request) {
		const current = this.#catalog?.entries.find((e) => e.key === request.key);
		if (!current) throw new UserError("unknown_key", `Unknown key: ${request.key}`, { key: request.key });
		let messages;
		let declarations;
		if ("messages" in request) {
			messages = validateMessages(request.messages);
			declarations = request.declarations === void 0 ? void 0 : validateDeclarations(request.declarations);
		} else {
			const cell = current.cells[request.locale];
			if (cell?.variants || cell?.editable === false) throw new UserError("not_editable", "This message has variants; save it with its variants.");
			textToPattern(request.text);
			messages = { [request.locale]: plainDraft(request.text) };
		}
		const after = new Map(Object.entries(current.cells).map(([l, cell]) => [l, cellDraft(cell)]));
		for (const [locale, draft] of Object.entries(messages)) after.set(locale, draft);
		const settled = settleDeclarations(declarations ?? current.declarations, [...after.values()]);
		const owner = this.#owners.get(request.key);
		const bySource = /* @__PURE__ */ new Map();
		for (const locale of Object.keys(messages)) {
			const index = owner?.locales.get(locale) ?? owner?.key ?? 0;
			bySource.set(index, [...bySource.get(index) ?? [], locale]);
		}
		if (owner && !bySource.has(owner.key)) bySource.set(owner.key, []);
		for (const [index, locales] of bySource) {
			const source = this.#sources[index];
			if (!source) throw new Error("Project is not loaded");
			const settings = await source.project.settings.get();
			for (const locale of locales) if (!settings.locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });
		}
		const before = this.#readFiles(this.#messageFiles());
		for (const [index, locales] of bySource) {
			const source = this.#sources[index];
			const db = source.project.db;
			if (!await db.selectFrom("inlang_bundle").select(["id"]).where("id", "=", request.key).executeTakeFirst()) {
				if (locales.length === 0) continue;
				throw new UserError("unknown_key", `Unknown key: ${request.key}`, { key: request.key });
			}
			await db.updateTable("inlang_bundle").set({ declarations: settled }).where("id", "=", request.key).execute();
			for (const locale of locales) await writeMessage(source.project, request.key, locale, messages[locale]);
			await this.#writeSource(source);
		}
		await this.#formatChanged(before);
		this.#catalog = await this.#buildCatalog();
		this.#takeSnapshot();
		const entry = this.#catalog.entries.find((e) => e.key === request.key);
		if (!entry) throw new Error(`Key disappeared after save: ${request.key}`);
		return {
			entry,
			revision: this.#catalog.revision
		};
	}
	/**
	* Takes the named declarations away from their keys. Only those no language
	* uses, as a save would settle them: a name still in use, or already gone
	* (the check was older than the files), is left alone and not counted.
	*/
	async #removeUnused(request) {
		const before = this.#readFiles(this.#messageFiles());
		const touched = /* @__PURE__ */ new Set();
		let removed = 0;
		for (const [key, targets] of Map.groupBy(request.variables, (v) => v.key)) {
			const current = this.catalog.entries.find((e) => e.key === key);
			const owner = this.#owners.get(key);
			if (!current || !owner) continue;
			const needed = new Set(settleDeclarations(current.declarations, Object.values(current.cells).map(cellDraft)).map((d) => d.name));
			const names = new Set(targets.map((t) => t.name).filter((name) => !needed.has(name) && current.declarations.some((d) => d.name === name)));
			if (names.size === 0) continue;
			const declarations = current.declarations.filter((d) => !names.has(d.name));
			for (const index of /* @__PURE__ */ new Set([owner.key, ...owner.locales.values()])) {
				const source = this.#sources[index];
				if (!source) continue;
				await source.project.db.updateTable("inlang_bundle").set({ declarations }).where("id", "=", key).execute();
				touched.add(index);
			}
			removed += names.size;
		}
		if (touched.size === 0) return {
			removed,
			revision: this.catalog.revision
		};
		for (const index of touched) await this.#writeSource(this.#sources[index]);
		await this.#formatChanged(before);
		this.#catalog = await this.#buildCatalog();
		this.#takeSnapshot();
		return {
			removed,
			revision: this.catalog.revision
		};
	}
	async #create(request) {
		const index = indexKeys(this.catalog.entries.map((e) => e.key));
		const { locales } = this.catalog;
		let shared = false;
		const added = /* @__PURE__ */ new Set();
		const keys = request.keys.map(({ key, declarations, messages }) => {
			const { error } = checkKey(key, index);
			if (error?.code === "exists" || added.has(key)) throw new UserError("duplicate_key", `The key already exists: ${key}`, { key });
			if (error) throw new UserError("invalid_key", `Not a valid key: ${key}`, { key });
			added.add(key);
			const drafts = validateMessages(messages);
			if (Object.keys(drafts).length === 0) throw invalid(`${key}: a key needs a message in at least one language`);
			for (const locale of Object.keys(drafts)) if (!locales.includes(locale)) throw new UserError("unknown_locale", `Unknown language: ${locale}`, { locale });
			return {
				key,
				drafts,
				declarations: settleDeclarations(validateDeclarations(declarations ?? []), Object.values(drafts))
			};
		});
		const all = indexKeys([...index.keys, ...added]);
		for (const key of added) {
			const check = checkKey(key, all);
			if (check.underText || check.overFolder) shared = true;
		}
		const source = request.source === void 0 ? this.#sources[0] : this.#sources.find((s) => s.pattern === request.source);
		if (!source) throw new UserError("unknown_pattern", `Not linked: ${request.source}`, { pattern: request.source ?? "" });
		const before = this.#readFiles(this.#messageFiles());
		try {
			for (const { key, drafts, declarations } of keys) {
				await source.project.db.insertInto("inlang_bundle").values({
					id: key,
					declarations
				}).execute();
				for (const [locale, draft] of Object.entries(drafts)) await writeMessage(source.project, key, locale, draft);
			}
			await this.#writeSource(source);
			await this.#formatChanged(before);
			if (shared && source.pattern) {
				const root = path.dirname(this.projectPath);
				for (const locale of locales) {
					const file = resolvePattern(root, source.pattern, locale);
					const now = new Set(keysInFile(readOrNull(file)));
					if (![...keysInFile(before.get(file) ?? null), ...keys.filter((k) => k.drafts[locale]).map((k) => k.key)].every((k) => now.has(k))) throw new UserError("create_failed", "The plugin can't store a text and a folder with the same name. Nothing was changed.");
				}
			}
			this.#catalog = await this.#buildCatalog();
			this.#takeSnapshot();
		} catch (error) {
			await this.#restore(before);
			throw error;
		}
		return {
			entries: this.catalog.entries.filter((e) => added.has(e.key)),
			revision: this.catalog.revision
		};
	}
	/** Puts the files back as they were and starts over from them, so nothing half-made is left in memory either. */
	async #restore(before) {
		for (const [file, content] of before) {
			if (readOrNull(file) === content) continue;
			if (content === null) fs.rmSync(file, { force: true });
			else fs.writeFileSync(file, content);
		}
		await this.#load();
	}
	/** The sources that hold something of a key: its bundle, and each language's message. */
	#sourcesOf(key) {
		const owner = this.#owners.get(key);
		return owner ? [.../* @__PURE__ */ new Set([owner.key, ...owner.locales.values()])] : [];
	}
	async #rename(request) {
		const renames = request.renames.filter((r) => r.from !== r.to);
		const moving = new Set(renames.map((r) => r.from));
		for (const { from } of renames) if (!this.#owners.has(from)) throw new UserError("unknown_key", `Unknown key: ${from}`, { key: from });
		const staying = this.catalog.entries.map((e) => e.key).filter((k) => !moving.has(k));
		const added = /* @__PURE__ */ new Set();
		for (const { to } of renames) {
			const { error } = checkKey(to, indexKeys([...staying, ...added]));
			if (error?.code === "exists" || added.has(to)) throw new UserError("duplicate_key", `The key already exists: ${to}`, { key: to });
			if (error) throw new UserError("invalid_key", `Not a valid key: ${to}`, { key: to });
			added.add(to);
		}
		if (renames.length === 0) return {
			renamed: 0,
			revision: this.catalog.revision
		};
		const all = indexKeys([...staying, ...added]);
		const shared = [...added].some((key) => {
			const check = checkKey(key, all);
			return check.underText || check.overFolder;
		});
		const before = this.#readFiles(this.#messageFiles());
		const touched = /* @__PURE__ */ new Set();
		try {
			const temporary = renames.map((r, i) => ({
				...r,
				via: `\u0000rename-${i}`
			}));
			for (const step of ["via", "to"]) for (const r of temporary) {
				const [source, target] = step === "via" ? [r.from, r.via] : [r.via, r.to];
				for (const index of this.#sourcesOf(r.from)) {
					const { db } = this.#sources[index].project;
					const bundle = await db.selectFrom("inlang_bundle").select(["declarations"]).where("id", "=", source).executeTakeFirst();
					if (!bundle) continue;
					await db.insertInto("inlang_bundle").values({
						id: target,
						declarations: bundle.declarations
					}).execute();
					await db.updateTable("inlang_message").set({ bundle_id: target }).where("bundle_id", "=", source).execute();
					await db.deleteFrom("inlang_bundle").where("id", "=", source).execute();
					touched.add(index);
				}
			}
			for (const index of touched) await this.#writeSource(this.#sources[index]);
			await this.#formatChanged(before);
			const expected = new Map(renames.map((r) => [r.to, Object.keys(this.catalog.entries.find((e) => e.key === r.from)?.cells ?? {}).sort().join()]));
			this.#catalog = await this.#buildCatalog();
			this.#takeSnapshot();
			const lost = this.catalog.entries.filter((e) => expected.has(e.key) && Object.keys(e.cells).sort().join() !== expected.get(e.key)).length;
			if (shared && (lost > 0 || renames.some((r) => !this.#owners.has(r.to)))) throw new UserError("create_failed", "The plugin can't store a text and a folder with the same name. Nothing was changed.");
		} catch (error) {
			await this.#restore(before);
			throw error;
		}
		return {
			renamed: renames.length,
			revision: this.catalog.revision
		};
	}
	async #removeKeys(request) {
		const keys = [...new Set(request.keys)];
		for (const key of keys) if (!this.#owners.has(key)) throw new UserError("unknown_key", `Unknown key: ${key}`, { key });
		if (keys.length === 0) return {
			removed: 0,
			revision: this.catalog.revision
		};
		const before = this.#readFiles(this.#messageFiles());
		const touched = /* @__PURE__ */ new Set();
		try {
			for (const key of keys) for (const index of this.#sourcesOf(key)) {
				const { db } = this.#sources[index].project;
				const messages = await db.selectFrom("inlang_message").select(["id"]).where("bundle_id", "=", key).execute();
				for (const { id } of messages) await db.deleteFrom("inlang_variant").where("message_id", "=", id).execute();
				await db.deleteFrom("inlang_message").where("bundle_id", "=", key).execute();
				await db.deleteFrom("inlang_bundle").where("id", "=", key).execute();
				touched.add(index);
			}
			for (const index of touched) await this.#writeSource(this.#sources[index]);
			await this.#formatChanged(before);
			this.#catalog = await this.#buildCatalog();
			this.#takeSnapshot();
		} catch (error) {
			await this.#restore(before);
			throw error;
		}
		return {
			removed: keys.length,
			revision: this.catalog.revision
		};
	}
	async #writeSource(source) {
		const dir = source.temp ? path.join(source.temp, "project.inlang") : this.projectPath;
		await saveProjectToDirectory({
			project: source.project,
			path: dir,
			fs
		});
	}
	/** Formats the message files that differ from `before` with the project's Prettier, if it has one. */
	async #formatChanged(before) {
		for (const [file, content] of this.#readFiles(this.#messageFiles())) if (content !== null && content !== before.get(file)) await formatWithProjectPrettier(file);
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
				db.selectFrom("inlang_bundle").select(["id", "declarations"]).execute(),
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
			const declarationsOf = new Map(bundles.map((b) => [b.id, b.declarations ?? []]));
			for (const id of bundleIds) {
				if (entries.has(id)) {
					errors.push(`The key "${id}" is in the files of both ${entries.get(id).source} and ${source.pattern}; paraglide-editor edits the first.`);
					continue;
				}
				const declarations = declarationsOf.get(id) ?? [];
				entries.set(id, several ? {
					key: id,
					cells: {},
					declarations,
					source: source.pattern
				} : {
					key: id,
					cells: {},
					declarations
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
				entry.cells[message.locale] = toCell(message.selectors.map((s) => s.name), variantsByMessage.get(message.id) ?? [], entry.declarations);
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
/** Writes one language's message of an existing key to the project's database, replacing the one it had. */
async function writeMessage(project, key, locale, draft) {
	const { db } = project;
	const selectors = draft.selectors.map((name) => ({
		type: "variable-reference",
		name
	}));
	const existing = await db.selectFrom("inlang_message").select(["id"]).where("bundle_id", "=", key).where("locale", "=", locale).executeTakeFirst();
	let messageId;
	if (existing) {
		messageId = existing.id;
		await db.updateTable("inlang_message").set({ selectors }).where("id", "=", messageId).execute();
		await db.deleteFrom("inlang_variant").where("message_id", "=", messageId).execute();
	} else messageId = (await db.insertInto("inlang_message").values({
		bundle_id: key,
		locale,
		selectors
	}).returning("id").executeTakeFirstOrThrow()).id;
	for (const variant of draft.variants) {
		const matches = draft.selectors.map((name) => {
			const value = variant.match[name] ?? "*";
			return value === "*" ? {
				type: "catchall-match",
				key: name
			} : {
				type: "literal-match",
				key: name,
				value
			};
		});
		await db.insertInto("inlang_variant").values({
			message_id: messageId,
			matches,
			pattern: textToPattern(variant.text)
		}).execute();
	}
}
function toCell(selectors, variants, declarations) {
	const only = variants[0];
	const editable = variants.every((v) => isEditablePattern(v.pattern));
	if (variants.length === 1 && only && selectors.length === 0 && only.matches.length === 0) {
		const text = patternToText(only.pattern);
		return {
			text,
			editable,
			variables: draftVariables({ text }, declarations)
		};
	}
	const sorted = sortVariants(variants.map((v) => ({
		match: Object.fromEntries([...selectors.map((s) => [s, "*"]), ...v.matches.filter((m) => selectors.includes(m.key)).map((m) => [m.key, m.type === "literal-match" ? m.value : "*"])]),
		text: patternToText(v.pattern)
	})), selectors, declarations);
	return {
		text: representative(sorted, selectors)?.text ?? "",
		editable,
		variables: draftVariables({
			selectors,
			variants: sorted
		}, declarations),
		selectors,
		variants: sorted
	};
}
/** A cell as the message it is, for saving it again. */
function cellDraft(cell) {
	return cell.variants ? {
		selectors: cell.selectors ?? [],
		variants: cell.variants
	} : plainDraft(cell.text);
}
var NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
function invalid(detail) {
	return new UserError("invalid_message", `Invalid message: ${detail}`, { detail });
}
/** Checks the shape of saved messages; texts are parsed (TextSyntaxError) on the way in. */
function validateMessages(messages) {
	const out = {};
	for (const [locale, value] of Object.entries(messages)) {
		const draft = value;
		if (!draft || !Array.isArray(draft.selectors) || !Array.isArray(draft.variants)) throw invalid(`${locale}: expected { selectors, variants }`);
		const selectors = draft.selectors;
		if (!selectors.every((s) => typeof s === "string" && NAME.test(s))) throw invalid(`${locale}: invalid selector`);
		if (new Set(selectors).size !== selectors.length) throw invalid(`${locale}: a selector is listed twice`);
		if (draft.variants.length === 0) throw invalid(`${locale}: a message needs at least one variant`);
		if (selectors.length === 0 && draft.variants.length !== 1) throw invalid(`${locale}: without selectors a message has one variant`);
		const seen = /* @__PURE__ */ new Set();
		out[locale] = {
			selectors,
			variants: draft.variants.map((v) => {
				if (!v || typeof v.text !== "string" || typeof v.match !== "object" || v.match === null) throw invalid(`${locale}: expected { match, text }`);
				const match = {};
				for (const s of selectors) {
					const m = v.match[s] ?? "*";
					if (typeof m !== "string" || m.trim() === "" || /[,=]/.test(m)) throw invalid(`${locale}: invalid value for ${s}`);
					match[s] = m.trim();
				}
				const id = selectors.map((s) => match[s]).join("\0");
				if (seen.has(id)) throw invalid(`${locale}: two variants match the same values`);
				seen.add(id);
				textToPattern(v.text);
				return {
					match,
					text: v.text
				};
			})
		};
	}
	return out;
}
function validateDeclarations(value) {
	if (!Array.isArray(value)) throw invalid("declarations must be a list");
	const names = /* @__PURE__ */ new Set();
	return value.map((d) => {
		if (!d || typeof d.name !== "string" || !NAME.test(d.name) || names.has(d.name)) throw invalid("invalid or repeated variable name");
		names.add(d.name);
		if (d.type === "input-variable") return {
			type: "input-variable",
			name: d.name
		};
		if (d.type !== "local-variable" || !d.value?.arg) throw invalid(`${d.name}: unknown declaration`);
		const { arg, annotation } = d.value;
		if (arg.type === "variable-reference" ? typeof arg.name !== "string" || !NAME.test(arg.name) : arg.type !== "literal" || typeof arg.value !== "string") throw invalid(`${d.name}: invalid value`);
		if (annotation !== void 0) {
			if (typeof annotation.name !== "string" || !/^[\p{L}_][\p{L}\p{N}_:.-]*$/u.test(annotation.name) || !Array.isArray(annotation.options)) throw invalid(`${d.name}: invalid function`);
			for (const o of annotation.options) if (!(typeof o?.name === "string" && /^[^\s=|{}$]+$/.test(o.name) && (o.value?.type === "literal" ? typeof o.value.value === "string" && !/\s/.test(o.value.value) : o.value?.type === "variable-reference" && typeof o.value.name === "string"))) throw invalid(`${d.name}: invalid option`);
		}
		return d;
	});
}
/** The dotted keys in a message file, however they are nested. */
function keysInFile(content) {
	if (content === null) return [];
	const visit = (value, key) => typeof value === "object" && value !== null && !Array.isArray(value) ? Object.entries(value).flatMap(([name, child]) => visit(child, key ? `${key}.${name}` : name)) : [key];
	return visit(JSON.parse(content), "");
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
		store.reloadIfChanged().catch((error) => {
			const detail = error instanceof UserError ? error.params["detail"] : String(error);
			broadcast("problem", {
				code: "reload_failed",
				detail
			});
		});
	};
	store.onReload = () => {
		rewatch();
		broadcast("reload", { revision: store.catalog.revision });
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
			const body = await readJson(req);
			if (typeof body["key"] !== "string") throw new UserError("bad_request", "Expected { key, locale, text } or { key, messages }.");
			let request;
			if (body["messages"] !== void 0) {
				if (typeof body["messages"] !== "object" || body["messages"] === null || Array.isArray(body["messages"])) throw new UserError("bad_request", "Expected messages: { [locale]: { selectors, variants } }.");
				request = {
					key: body["key"],
					messages: body["messages"],
					...body["declarations"] !== void 0 ? { declarations: body["declarations"] } : {}
				};
			} else {
				if (typeof body["locale"] !== "string" || typeof body["text"] !== "string") throw new UserError("bad_request", "Expected { key, locale, text } or { key, messages }.");
				request = {
					key: body["key"],
					locale: body["locale"],
					text: body["text"]
				};
			}
			const result = await store.save(request);
			sendJson(res, 200, result);
			broadcast("saved", {
				revision: result.revision,
				key: request.key
			});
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
			store.onReload = void 0;
			stopWatching();
			for (const client of clients) client.end();
			await new Promise((resolve) => server.close(() => resolve()));
		}
	};
}
function parseRename(body) {
	const renames = typeof body === "object" && body !== null ? body["renames"] : void 0;
	const isPair = (r) => typeof r === "object" && r !== null && typeof r["from"] === "string" && typeof r["to"] === "string";
	if (!Array.isArray(renames) || !renames.every(isPair)) throw new UserError("bad_request", "Expected { renames: [{ from, to }] }.");
	return { renames: renames.map((r) => ({
		from: r.from,
		to: r.to
	})) };
}
function parseRemoveKeys(body) {
	const keys = typeof body === "object" && body !== null ? body["keys"] : void 0;
	if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) throw new UserError("bad_request", "Expected { keys: [string] }.");
	return { keys };
}
function parseRemoveUnused(body) {
	const variables = typeof body === "object" && body !== null ? body["variables"] : void 0;
	if (!Array.isArray(variables) || !variables.every((v) => typeof v === "object" && v !== null && typeof v["key"] === "string" && typeof v["name"] === "string")) throw new UserError("bad_request", "Expected { variables: [{ key, name }] }.");
	return { variables };
}
/** Checks the outline of a CreateRequest; the store validates the keys and messages. */
function parseCreate(body) {
	const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
	const keys = isObject(body) ? body["keys"] : void 0;
	const source = isObject(body) ? body["source"] : void 0;
	if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => isObject(k) && typeof k["key"] === "string" && isObject(k["messages"])) || source !== void 0 && typeof source !== "string") throw new UserError("bad_request", "Expected { keys: [{ key, messages }], source? }.");
	return {
		keys,
		...source !== void 0 ? { source } : {}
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
		res.end("paraglide-editor: the UI is not built. Run `bun run build`, or `bun run dev` for development.\n");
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
var HELP = `paraglide-editor – edit Paraglide JS translations in a table in your browser

Usage:
  paraglide-editor [--project <path>] [--port <number>] [--no-open]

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
	console.log(`paraglide-editor: loading ${path.relative(process.cwd(), projectPath) || projectPath}`);
	const store = new ProjectStore(projectPath);
	const catalog = await store.load();
	for (const error of catalog.errors) console.warn(`paraglide-editor: inlang warning: ${error}`);
	const here = path.dirname(fileURLToPath(import.meta.url));
	const server = await startServer({
		store,
		webDir: path.join(here, "web"),
		port
	});
	console.log(`paraglide-editor: ${catalog.entries.length} keys, ${catalog.locales.join(", ")}`);
	console.log(`paraglide-editor: running at ${server.url}  (Ctrl+C to quit)`);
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
		child.on("error", () => console.log(`paraglide-editor: open ${url} in your browser`));
		child.unref();
	} catch {
		console.log(`paraglide-editor: open ${url} in your browser`);
	}
}
function readVersion() {
	const file = fileURLToPath(new URL("../package.json", import.meta.url));
	return JSON.parse(fs.readFileSync(file, "utf8")).version;
}
function fail(message) {
	console.error(`paraglide-editor: ${message}`);
	process.exit(1);
}
main().catch((error) => {
	console.error("paraglide-editor:", error);
	process.exit(1);
});
export {};
