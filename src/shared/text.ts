/**
 * Conversion between the text a user edits ("Hej {name}") and the inlang
 * pattern AST that @inlang/sdk stores. Only text and plain variable
 * references are supported; anything else makes a message read-only.
 *
 * Escapes follow the inlang message format: \{ \} and \\ are literal.
 */

export type TextNode = { type: "text"; value: string };
export type VariableNode = {
  type: "expression";
  arg: { type: "variable-reference"; name: string };
};
export type SimpleNode = TextNode | VariableNode;

/** Any pattern node, as loosely typed as the UI needs it. */
export type PatternNode = { type: string; [key: string]: unknown };

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export type TextSyntaxCode = "unclosed" | "unopened" | "invalid_variable";

/** A malformed message. `code` and `text` let the UI show a translated explanation. */
export class TextSyntaxError extends Error {
  constructor(
    readonly code: TextSyntaxCode,
    /** The offending expression, for "invalid_variable". */
    readonly text?: string,
  ) {
    super(
      code === "unclosed"
        ? "A { has no matching }. Write \\{ for a literal brace."
        : code === "unopened"
          ? "A } has no matching {. Write \\} for a literal brace."
          : `${text} is not a valid variable name. Write \\{ for a literal brace.`,
    );
  }
}

export function isSimplePattern(pattern: readonly PatternNode[]): pattern is SimpleNode[] {
  return pattern.every(
    (node) =>
      node.type === "text" ||
      (node.type === "expression" &&
        node["annotation"] === undefined &&
        (node["arg"] as { type?: string } | undefined)?.type === "variable-reference"),
  );
}

export function escapeText(value: string): string {
  return value.replace(/[\\{}]/g, (c) => `\\${c}`);
}

/** Pattern → editable text. Non-simple nodes are rendered for display only. */
export function patternToText(pattern: readonly PatternNode[]): string {
  return pattern.map(nodeToText).join("");
}

function nodeToText(node: PatternNode): string {
  if (node.type === "text") return escapeText(String(node["value"] ?? ""));
  if (node.type === "expression") {
    const arg = node["arg"] as { type: string; name?: string; value?: string } | undefined;
    const argText =
      arg?.type === "variable-reference" ? (arg.name ?? "") : `|${arg?.value ?? ""}|`;
    const annotation = node["annotation"] as { name?: string } | undefined;
    return annotation?.name ? `{${argText}: ${annotation.name}}` : `{${argText}}`;
  }
  if (node.type === "markup-start") return `{#${String(node["name"])}}`;
  if (node.type === "markup-end") return `{/${String(node["name"])}}`;
  if (node.type === "markup-standalone") return `{#${String(node["name"])}/}`;
  return "{…}";
}

/** Editable text → pattern. Throws TextSyntaxError for malformed input. */
export function textToPattern(text: string): SimpleNode[] {
  const out: SimpleNode[] = [];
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
      const end = text.indexOf("}", i + 1);
      if (end === -1) throw new TextSyntaxError("unclosed");
      const name = text.slice(i + 1, end).trim();
      if (!IDENTIFIER.test(name)) {
        throw new TextSyntaxError("invalid_variable", text.slice(i, end + 1));
      }
      flush();
      out.push({ type: "expression", arg: { type: "variable-reference", name } });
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

/** Variable names in a pattern, in order of first appearance. */
export function patternVariables(pattern: readonly PatternNode[]): string[] {
  const names = new Set<string>();
  for (const node of pattern) {
    if (node.type !== "expression") continue;
    const arg = node["arg"] as { type?: string; name?: string } | undefined;
    if (arg?.type === "variable-reference" && arg.name) names.add(arg.name);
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
