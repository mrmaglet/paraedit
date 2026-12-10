/**
 * Conversion between the text a user edits and the inlang pattern AST that
 * @inlang/sdk stores. The text is the message syntax of the JSON files that
 * @inlang/plugin-message-format reads and writes, so what you type is what
 * ends up in the file:
 *
 *   Hej {name}                                   a variable
 *   {price: number style=currency currency=SEK}  a variable with a formatter
 *   {when: datetime dateStyle=long}              …options are name=value
 *   {label: number unit=|kilometer-per-hour|}    …|quoted| when a value has spaces
 *   {d: relativetime unit=$unit}                 …$name reads another variable
 *   {#link href=|/kassa|}Till kassan{/link}      markup (Paraglide's parts API)
 *   {#br/}                                       standalone markup
 *   \{ \} \\                                     literal braces and backslash
 *
 * Input is lenient where the meaning is clear (`{$n :number}` in MessageFormat 2
 * style, `{n:number}` without the space); output is always the plugin's form.
 */

export type Literal = { type: "literal"; value: string };
export type VariableRef = { type: "variable-reference"; name: string };
export type Option = { name: string; value: Literal | VariableRef };
export type Annotation = { type: "function-reference"; name: string; options: Option[] };
export type Expression = { type: "expression"; arg: VariableRef | Literal; annotation?: Annotation };
export type MarkupAttribute = { name: string; value: Literal | true };
export type Markup = {
  type: "markup-start" | "markup-end" | "markup-standalone";
  name: string;
  options?: Option[];
  attributes?: MarkupAttribute[];
};
export type TextNode = { type: "text"; value: string };
export type PatternNode = TextNode | Expression | Markup;
export type Pattern = PatternNode[];

/** A pattern node as it comes from the SDK: loosely typed. */
export type LooseNode = { type: string; [key: string]: unknown };

/** Variable names: what Paraglide turns into an input property. */
const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** Formatter names, e.g. number, datetime, icu:pound. */
const FUNCTION = /^[\p{L}_][\p{L}\p{N}_:.-]*$/u;
/** Option names, e.g. minimumFractionDigits, u:locale. */
const OPTION = /^[\p{L}_][\p{L}\p{N}_:.-]*$/u;

export type TextSyntaxCode = "unclosed" | "unopened" | "invalid_variable" | "invalid_expression" | "invalid_markup";

/** A malformed message. `code` and `text` let the UI show a translated explanation. */
export class TextSyntaxError extends Error {
  constructor(
    readonly code: TextSyntaxCode,
    /** The offending placeholder, e.g. "{två ord}". */
    readonly text?: string,
  ) {
    super(
      code === "unclosed"
        ? "A { has no matching }. Write \\{ for a literal brace."
        : code === "unopened"
          ? "A } has no matching {. Write \\} for a literal brace."
          : code === "invalid_variable"
            ? `${text} is not a valid variable name. Write \\{ for a literal brace.`
            : code === "invalid_expression"
              ? `${text} is not a valid placeholder. Write {name} or {name: function option=value}.`
              : `${text} is not valid markup. Write {#tag}…{/tag} or {#tag/}.`,
    );
  }
}

export function escapeText(value: string): string {
  return value.replace(/[\\{}]/g, (c) => `\\${c}`);
}

// ---------------------------------------------------------------------------
// Parsing

/** Index of the `}` closing the placeholder opened at `open`, skipping |quoted| literals; -1 if none. */
function closingBrace(text: string, open: number): number {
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
function readQuoted(text: string, at: number): { value: string; next: number } | undefined {
  let value = "";
  for (let i = at + 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && (text[i + 1] === "|" || text[i + 1] === "\\" || text[i + 1] === "}" || text[i + 1] === "{")) {
      value += text[i + 1];
      i++;
    } else if (c === "|") {
      return { value, next: i + 1 };
    } else {
      value += c;
    }
  }
  return undefined;
}

/** Options after a function or markup name: ` a=1 b=$x c=|two words|`. Undefined if malformed. */
function parseOptions(rest: string): { options: Option[]; attributes: MarkupAttribute[]; standalone: boolean } | undefined {
  const options: Option[] = [];
  const attributes: MarkupAttribute[] = [];
  let standalone = false;
  let i = 0;
  const skip = () => {
    while (i < rest.length && /\s/.test(rest[i]!)) i++;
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
    if (!name || !OPTION.test(name)) return undefined;
    i += name.length;
    skip();
    if (rest[i] !== "=") {
      if (!attribute) return undefined;
      attributes.push({ name, value: true });
      continue;
    }
    i++;
    skip();
    let value: Literal | VariableRef;
    if (rest[i] === "|") {
      const quoted = readQuoted(rest, i);
      if (!quoted) return undefined;
      value = { type: "literal", value: quoted.value };
      i = quoted.next;
    } else {
      const token = /^[^\s|{}]+/.exec(rest.slice(i))?.[0];
      if (!token) return undefined;
      // A trailing "/" closes standalone markup: {#img src=x/}
      const bare = token.endsWith("/") && rest.slice(i + token.length).trim() === "" ? token.slice(0, -1) : token;
      if (token.startsWith("$")) {
        const ref = bare.slice(1);
        if (!NAME.test(ref)) return undefined;
        value = { type: "variable-reference", name: ref };
      } else {
        if (!bare) return undefined;
        value = { type: "literal", value: bare };
      }
      i += bare.length;
    }
    if (attribute) {
      if (value.type !== "literal") return undefined;
      attributes.push({ name, value });
    } else {
      options.push({ name, value });
    }
  }
  return { options, attributes, standalone };
}

/** One placeholder's inside (between the braces) as a pattern node. Throws TextSyntaxError. */
export function parsePlaceholder(body: string): Expression | Markup {
  const raw = `{${body}}`;
  const inner = body.trim();
  if (inner.startsWith("#") || inner.startsWith("/")) {
    const end = inner.startsWith("/");
    const name = /^[^\s=/@|{}]+/.exec(inner.slice(1))?.[0];
    if (!name || !FUNCTION.test(name)) throw new TextSyntaxError("invalid_markup", raw);
    const parsed = parseOptions(inner.slice(1 + name.length));
    if (!parsed || (end && parsed.standalone)) throw new TextSyntaxError("invalid_markup", raw);
    return {
      type: end ? "markup-end" : parsed.standalone ? "markup-standalone" : "markup-start",
      name,
      ...(parsed.options.length ? { options: parsed.options } : {}),
      ...(parsed.attributes.length ? { attributes: parsed.attributes } : {}),
    };
  }
  // {name: function options} – also {$name :function} and {name:function}.
  const annotated = /^\$?([^\s:|{}=$]+)\s*:\s*([^\s=|{}$]+)([\s\S]*)$/u.exec(inner);
  if (annotated) {
    const [, name, fn, rest] = annotated as unknown as [string, string, string, string];
    if (!NAME.test(name)) throw new TextSyntaxError("invalid_variable", raw);
    if (!FUNCTION.test(fn)) throw new TextSyntaxError("invalid_expression", raw);
    if (rest && !/^\s/.test(rest)) throw new TextSyntaxError("invalid_expression", raw);
    const parsed = parseOptions(rest);
    if (!parsed || parsed.attributes.length || parsed.standalone) throw new TextSyntaxError("invalid_expression", raw);
    return {
      type: "expression",
      arg: { type: "variable-reference", name },
      annotation: { type: "function-reference", name: fn, options: parsed.options },
    };
  }
  const name = inner.startsWith("$") ? inner.slice(1) : inner;
  if (!NAME.test(name)) throw new TextSyntaxError("invalid_variable", raw);
  return { type: "expression", arg: { type: "variable-reference", name } };
}

/** Editable text → pattern. Throws TextSyntaxError for malformed input. */
export function textToPattern(text: string): Pattern {
  const out: Pattern = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ type: "text", value: buffer });
    buffer = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\") {
      const next = text[i + 1];
      if (next === "{" || next === "}" || next === "\\") {
        buffer += next;
        i++;
      } else {
        buffer += c;
      }
    } else if (c === "{") {
      const end = closingBrace(text, i);
      if (end === -1) throw new TextSyntaxError("unclosed");
      const node = parsePlaceholder(text.slice(i + 1, end));
      flush();
      out.push(node);
      i = end;
    } else if (c === "}") {
      throw new TextSyntaxError("unopened");
    } else {
      buffer += c;
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------
// Serializing (the plugin's serializePattern, so the text matches the file)

function optionLiteral(value: string): string {
  return /^[^\s|\\{}$][^\s|\\{}]*$/.test(value) ? value : `|${escapeQuoted(value)}|`;
}

function escapeQuoted(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/}/g, "\\}");
}

export function formatOption(option: Option, markup = false): string {
  if (option.value.type === "variable-reference") return `${option.name}=$${option.value.name}`;
  return `${option.name}=${markup ? `|${escapeQuoted(option.value.value)}|` : optionLiteral(option.value.value)}`;
}

export function annotationToText(annotation: Annotation): string {
  return [annotation.name, ...annotation.options.map((o) => formatOption(o))].join(" ");
}

export function nodeToText(node: PatternNode | LooseNode): string {
  if (node.type === "text") return escapeText(String((node as TextNode).value ?? ""));
  if (node.type === "expression") {
    const { arg, annotation } = node as Expression;
    const argText = arg?.type === "variable-reference" ? arg.name : `|${escapeQuoted(String(arg?.value ?? ""))}|`;
    return annotation ? `{${argText}: ${annotationToText({ ...annotation, options: annotation.options ?? [] })}}` : `{${argText}}`;
  }
  if (node.type === "markup-start" || node.type === "markup-end" || node.type === "markup-standalone") {
    const markup = node as Markup;
    const meta = [
      ...(markup.options ?? []).map((o) => formatOption(o, true)),
      ...(markup.attributes ?? []).map((a) => (a.value === true ? `@${a.name}` : `@${a.name}=|${escapeQuoted(a.value.value)}|`)),
    ].join(" ");
    const prefix = node.type === "markup-end" ? "/" : "#";
    const body = meta ? `${markup.name} ${meta}` : markup.name;
    return node.type === "markup-standalone" ? `{${prefix}${body}/}` : `{${prefix}${body}}`;
  }
  return "{…}";
}

/** Pattern → editable text. */
export function patternToText(pattern: readonly (PatternNode | LooseNode)[]): string {
  return pattern.map(nodeToText).join("");
}

/**
 * True when paraglide-editor can write the pattern back as it is: everything the
 * message-format plugin can serialize. Literal arguments (`{|x| :fn}`), which
 * other plugins may create, can't be.
 */
export function isEditablePattern(pattern: readonly (PatternNode | LooseNode)[]): boolean {
  return pattern.every((node) => {
    if (node.type === "text") return true;
    if (node.type === "expression") return (node as Expression).arg?.type === "variable-reference";
    return node.type === "markup-start" || node.type === "markup-end" || node.type === "markup-standalone";
  });
}

/** True for patterns of text and plain {variables} only. */
export function isSimplePattern(pattern: readonly (PatternNode | LooseNode)[]): boolean {
  return pattern.every(
    (node) =>
      node.type === "text" ||
      (node.type === "expression" &&
        (node as Expression).annotation === undefined &&
        (node as Expression).arg?.type === "variable-reference"),
  );
}

// ---------------------------------------------------------------------------
// Variables

/** Variable names a pattern reads (arguments and $options), in order of first appearance. */
export function patternVariables(pattern: readonly (PatternNode | LooseNode)[]): string[] {
  const names = new Set<string>();
  for (const node of pattern) {
    if (node.type === "expression") {
      const { arg, annotation } = node as Expression;
      if (arg?.type === "variable-reference" && arg.name) names.add(arg.name);
      for (const o of annotation?.options ?? []) if (o.value.type === "variable-reference") names.add(o.value.name);
    } else if (node.type.startsWith("markup")) {
      for (const o of (node as Markup).options ?? []) if (o.value.type === "variable-reference") names.add(o.value.name);
    }
  }
  return [...names];
}

/** Variable names in editable text; tolerant of malformed input. */
export function textVariables(text: string): string[] {
  try {
    return patternVariables(textToPattern(text));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Tokens, for highlighting text that may be half-typed

export type Token =
  | { kind: "text"; raw: string; start: number }
  | { kind: "escape"; raw: string; start: number }
  | { kind: "expression"; raw: string; start: number; node: Expression }
  | { kind: "markup"; raw: string; start: number; node: Markup }
  | { kind: "error"; raw: string; start: number; code: TextSyntaxCode };

/** Splits text into tokens without throwing: malformed placeholders become "error" tokens. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let buffer = "";
  let bufferStart = 0;
  const flush = (at: number) => {
    if (buffer) tokens.push({ kind: "text", raw: buffer, start: bufferStart });
    buffer = "";
    bufferStart = at;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && (text[i + 1] === "{" || text[i + 1] === "}" || text[i + 1] === "\\")) {
      flush(i);
      tokens.push({ kind: "escape", raw: text.slice(i, i + 2), start: i });
      i++;
      bufferStart = i + 1;
    } else if (c === "{") {
      flush(i);
      const end = closingBrace(text, i);
      if (end === -1) {
        // Up to the next brace or the end: the part that is unclosed.
        const next = text.indexOf("{", i + 1);
        const stop = next === -1 ? text.length : next;
        tokens.push({ kind: "error", raw: text.slice(i, stop), start: i, code: "unclosed" });
        i = stop - 1;
      } else {
        const raw = text.slice(i, end + 1);
        try {
          const node = parsePlaceholder(text.slice(i + 1, end));
          tokens.push(node.type === "expression" ? { kind: "expression", raw, start: i, node } : { kind: "markup", raw, start: i, node });
        } catch (e) {
          tokens.push({ kind: "error", raw, start: i, code: e instanceof TextSyntaxError ? e.code : "invalid_expression" });
        }
        i = end;
      }
      bufferStart = i + 1;
    } else if (c === "}") {
      flush(i);
      tokens.push({ kind: "error", raw: "}", start: i, code: "unopened" });
      bufferStart = i + 1;
    } else {
      if (!buffer) bufferStart = i;
      buffer += c;
    }
  }
  flush(text.length);
  return tokens;
}

// ---------------------------------------------------------------------------
// Typing braces

/** Where the closed placeholder around a caret starts, finished or not (`{}`, `{na}`); undefined outside one. */
export function placeholderAt(text: string, caret: number): number | undefined {
  return tokenize(text).find((t) => t.start < caret && caret < t.start + t.raw.length && t.raw.startsWith("{") && t.raw.endsWith("}"))?.start;
}

const isEscaped = (text: string, at: number) => /\\*$/.exec(text.slice(0, at))![0].length % 2 === 1;

/**
 * What a key does to braces beyond the ordinary, as in a code editor: `{` adds
 * its `}` or goes around a selected word, `}` steps over the one already there,
 * and Backspace in an empty pair removes both. Undefined: the key does what it
 * always does. `insert` replaces `from`–`to`, and the caret ends up at `caret`.
 */
export function braceEdit(text: string, start: number, end: number, key: string): { from: number; to: number; insert: string; caret: number } | undefined {
  if (key === "{") {
    // `\{` is a literal brace, and a placeholder can't hold another.
    if (isEscaped(text, start) || placeholderAt(text, start) !== undefined) return undefined;
    const selected = text.slice(start, end);
    if (NAME.test(selected)) return { from: start, to: end, insert: `{${selected}}`, caret: end + 2 };
    // Right before a word the brace is meant for that word.
    if (/^[\p{L}\p{N}_$#/}]/u.test(text.slice(end))) return undefined;
    return { from: start, to: end, insert: "{}", caret: start + 1 };
  }
  if (start !== end || text[start] !== "}") return undefined;
  if (key === "}" && placeholderAt(text, start) !== undefined) return { from: start, to: start, insert: "", caret: start + 1 };
  if (key === "Backspace" && text[start - 1] === "{" && !isEscaped(text, start - 1)) return { from: start - 1, to: start + 1, insert: "", caret: start - 1 };
  return undefined;
}
