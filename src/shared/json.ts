/**
 * Finds a message in a message file and returns it exactly as it is written there:
 * the property with its name, in the file's own formatting, moved to the left margin.
 * The key's levels can be nested, dotted names, or a mix of both.
 */
export function findMessage(json: string, key: string): { text: string; line: number } | undefined {
  try {
    JSON.parse(json);
  } catch {
    return undefined;
  }
  // From here on the JSON is known to be valid, so the scan only has to find where things end.
  let at = 0;
  let found: { start: number; end: number } | undefined;
  const space = () => {
    while (/\s/.test(json[at] ?? "")) at++;
  };
  const string = (): string => {
    const start = at++;
    while (json[at] !== '"') at += json[at] === "\\" ? 2 : 1;
    return JSON.parse(json.slice(start, ++at)) as string;
  };
  /** Moves past a value. `path` is its dotted key; undefined inside a message's own structure. */
  const value = (path: string | undefined) => {
    space();
    const open = json[at];
    if (open === '"') {
      string();
    } else if (open === "{" || open === "[") {
      const close = open === "{" ? "}" : "]";
      at++;
      space();
      while (json[at] !== close) {
        if (open === "[") {
          value(undefined);
        } else {
          const start = at;
          const name = string();
          space();
          at++; // the colon
          space();
          const child = path === undefined ? undefined : path ? `${path}.${name}` : name;
          const folder = json[at] === "{";
          value(child);
          // The last one counts if a name is repeated, as in JSON.parse.
          if (child === key && !folder) found = { start, end: at };
        }
        space();
        if (json[at] === ",") at++;
        space();
      }
      at++;
    } else {
      while (/[^\s,\]}]/.test(json[at] ?? " ")) at++;
    }
  };
  value("");
  if (!found) return undefined;

  const before = json.slice(0, found.start);
  const indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))![0];
  const text = json
    .slice(found.start, found.end)
    .split(/\r?\n/)
    .map((line, i) => (i > 0 && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
  return { text, line: before.split("\n").length };
}

// ---------------------------------------------------------------------------
// A strict JSON parser that keeps where everything is, for the syntax check

/** Where something is in a file: 1-based line and column, and the 0-based offset. */
export type Position = { offset: number; line: number; column: number };

export type JsonProperty = { key: string; keyAt: number; value: JsonNode };

export type JsonNode =
  | { type: "object"; start: number; end: number; properties: JsonProperty[] }
  | { type: "array"; start: number; end: number; items: JsonNode[] }
  | { type: "string"; start: number; end: number; value: string }
  | { type: "number"; start: number; end: number; value: number }
  | { type: "boolean"; start: number; end: number; value: boolean }
  | { type: "null"; start: number; end: number; value: null };

/** Why a file isn't valid JSON, in terms the UI explains. */
export type JsonSyntaxReason =
  | "bom"
  | "empty"
  | "unexpected_end"
  | "unexpected_character"
  | "trailing_comma"
  | "missing_comma"
  | "missing_colon"
  | "comment"
  | "single_quotes"
  | "unquoted_key"
  | "unterminated_string"
  | "control_character"
  | "invalid_escape"
  | "invalid_number"
  | "extra_content";

export type JsonSyntaxError = { reason: JsonSyntaxReason; at: number; found?: string };

export type JsonParseResult = { ok: true; value: JsonNode } | { ok: false; error: JsonSyntaxError };

class Stop extends Error {
  constructor(readonly error: JsonSyntaxError) {
    super(error.reason);
  }
}

/** Parses JSON as JSON.parse does (RFC 8259), but says where and why it fails, and keeps each value's place. */
export function parseJson(text: string): JsonParseResult {
  let at = 0;
  const fail = (reason: JsonSyntaxReason, where = at): never => {
    throw new Stop({ reason, at: where, ...(where < text.length ? { found: [...text.slice(where, where + 2)][0] } : {}) });
  };
  const space = () => {
    while (at < text.length) {
      const c = text[at]!;
      if (c === " " || c === "\t" || c === "\n" || c === "\r") at++;
      else if (c === "/" && (text[at + 1] === "/" || text[at + 1] === "*")) fail("comment");
      else break;
    }
  };
  /** What a stray character most likely is. */
  const unexpected = (): never => {
    if (at >= text.length) fail("unexpected_end");
    const c = text[at]!;
    if (c === "'") fail("single_quotes");
    if (c === "/" && (text[at + 1] === "/" || text[at + 1] === "*")) fail("comment");
    return fail("unexpected_character");
  };
  const string = (): string => {
    const start = at++;
    let value = "";
    while (true) {
      if (at >= text.length) fail("unterminated_string", start);
      const c = text[at]!;
      if (c === '"') {
        at++;
        return value;
      }
      if (c === "\n" || c === "\r") fail("unterminated_string", start);
      if (c < " ") fail("control_character");
      if (c === "\\") {
        const e = text[at + 1];
        const simple: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (e !== undefined && simple[e] !== undefined) {
          value += simple[e];
          at += 2;
        } else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(at + 2, at + 6))) {
          value += String.fromCharCode(parseInt(text.slice(at + 2, at + 6), 16));
          at += 6;
        } else {
          fail("invalid_escape");
        }
        continue;
      }
      value += c;
      at++;
    }
  };
  const value = (): JsonNode => {
    space();
    const start = at;
    const c = text[at];
    if (c === "{") {
      at++;
      const properties: JsonProperty[] = [];
      let lastComma = at;
      space();
      if (text[at] === "}") {
        at++;
        return { type: "object", start, end: at, properties };
      }
      while (true) {
        space();
        if (text[at] === "}") fail("trailing_comma", lastComma);
        if (text[at] !== '"') {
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
        properties.push({ key, keyAt, value: value() });
        space();
        if (text[at] === ",") {
          lastComma = at++;
          continue;
        }
        if (text[at] === "}") {
          at++;
          return { type: "object", start, end: at, properties };
        }
        if (at >= text.length) fail("unexpected_end");
        if (text[at] === '"') fail("missing_comma");
        unexpected();
      }
    }
    if (c === "[") {
      at++;
      const items: JsonNode[] = [];
      let lastComma = at;
      space();
      if (text[at] === "]") {
        at++;
        return { type: "array", start, end: at, items };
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
          return { type: "array", start, end: at, items };
        }
        if (at >= text.length) fail("unexpected_end");
        if (/["{[\d-]|t|f|n/.test(text[at]!)) fail("missing_comma");
        unexpected();
      }
    }
    if (c === '"') return { type: "string", start, value: string(), end: at };
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at, at + 400));
    if (c === "-" || (c !== undefined && c >= "0" && c <= "9")) {
      if (!number) fail("invalid_number");
      const after = text[at + number![0].length];
      if (after !== undefined && /[\d.eE]/.test(after)) fail("invalid_number");
      at += number![0].length;
      return { type: "number", start, end: at, value: Number(number![0]) };
    }
    for (const [word, node] of [
      ["true", { type: "boolean", value: true }],
      ["false", { type: "boolean", value: false }],
      ["null", { type: "null", value: null }],
    ] as const) {
      if (text.startsWith(word, at)) {
        at += word.length;
        return { ...node, start, end: at } as JsonNode;
      }
    }
    return unexpected();
  };

  try {
    if (text.startsWith("﻿")) fail("bom", 0);
    if (text.trim() === "") fail("empty", 0);
    const root = value();
    space();
    if (at < text.length) fail("extra_content");
    return { ok: true, value: root };
  } catch (e) {
    if (e instanceof Stop) return { ok: false, error: e.error };
    throw e;
  }
}

/** Line and column (1-based, counted in characters) of an offset. */
export function positionOf(text: string, offset: number): Position {
  let line = 1;
  let lineStart = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { offset, line, column: [...text.slice(lineStart, offset)].length + 1 };
}
