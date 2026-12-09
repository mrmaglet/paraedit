/**
 * Renders a message the way Paraglide JS's compiled function would, for the
 * live preview: picks the variant (literal matches first, then the fallback)
 * and formats values with the same Intl calls as Paraglide's registry.
 */

import type { Declaration, Variant } from "./types.ts";
import { textToPattern, type Annotation, type Expression, type Option, type Pattern } from "./text.ts";

export type PreviewPart =
  | { type: "text"; value: string }
  /** A value put in for a placeholder; `name` is the variable. */
  | { type: "value"; value: string; name: string; missing?: boolean }
  | { type: "markup"; kind: "start" | "end" | "standalone"; name: string };

export type Preview = {
  parts: PreviewPart[];
  /** Index (in the given variants) of the variant used; undefined when none matched. */
  variant: number | undefined;
  /** Set when a formatter failed, e.g. an unknown currency code. */
  error?: string;
};

const NUMERIC_OPTIONS = new Set([
  "minimumIntegerDigits",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "minimumSignificantDigits",
  "maximumSignificantDigits",
  "roundingIncrement",
  "fractionalSecondDigits",
]);
const BOOLEAN_OPTIONS = new Set(["useGrouping", "hour12"]);

class Evaluator {
  #cache = new Map<string, unknown>();
  error: string | undefined;
  constructor(
    readonly declarations: Declaration[],
    readonly inputs: Record<string, unknown>,
    readonly locale: string,
  ) {}

  /** A variable's value: an input, or a derived variable computed from one. */
  value(name: string, depth = 0): unknown {
    if (this.#cache.has(name)) return this.#cache.get(name);
    const d = this.declarations.find((x) => x.name === name);
    let value: unknown;
    if (d?.type === "local-variable" && depth < 20) value = this.expression(d.value, depth + 1);
    else value = this.inputs[name];
    this.#cache.set(name, value);
    return value;
  }

  expression(expression: Expression, depth = 0): unknown {
    const raw = expression.arg.type === "literal" ? expression.arg.value : this.value(expression.arg.name, depth);
    return expression.annotation ? this.call(expression.annotation, raw, depth) : raw;
  }

  options(options: Option[], depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const o of options) {
      const v = o.value.type === "variable-reference" ? this.value(o.value.name, depth) : o.value.value;
      if (typeof v === "string" && NUMERIC_OPTIONS.has(o.name) && /^\d+$/.test(v)) out[o.name] = Number(v);
      else if (typeof v === "string" && BOOLEAN_OPTIONS.has(o.name) && (v === "true" || v === "false")) out[o.name] = v === "true";
      else out[o.name] = v;
    }
    return out;
  }

  call(annotation: Annotation, input: unknown, depth = 0): unknown {
    const options = this.options(annotation.options, depth);
    try {
      return format(annotation.name, this.locale, input, options);
    } catch (e) {
      this.error ??= e instanceof Error ? e.message : String(e);
      return input;
    }
  }
}

/** Calls a Paraglide registry function. Unknown names return the input as is, as Paraglide does. */
export function format(name: string, locale: string, input: unknown, options: Record<string, unknown>): unknown {
  switch (name) {
    case "plural": {
      const { offset, ...rest } = options;
      return new Intl.PluralRules(locale, rest as Intl.PluralRulesOptions).select(Number(input) - Number(offset ?? 0));
    }
    case "number":
    case "icu:pound": {
      const { style, offset, ...rest } = options;
      const intl: Record<string, unknown> = { ...rest };
      if (style === "integer") intl["maximumFractionDigits"] ??= 0;
      else if (style === "decimal" || style === "percent" || style === "unit" || (style === "currency" && rest["currency"])) intl["style"] = style;
      const n = Number(input) - Number(name === "icu:pound" ? (offset ?? 0) : 0);
      return new Intl.NumberFormat(locale, intl as Intl.NumberFormatOptions).format(n);
    }
    case "datetime":
    case "date":
    case "time": {
      const { style, ...rest } = options;
      const intl: Record<string, unknown> = { ...rest };
      if (name !== "datetime" && style !== undefined) intl[name === "date" ? "dateStyle" : "timeStyle"] = style;
      const picksFields = ["dateStyle", "timeStyle", "weekday", "era", "year", "month", "day", "dayPeriod", "hour", "minute", "second", "fractionalSecondDigits", "timeZoneName"].some(
        (k) => intl[k] !== undefined,
      );
      if (!picksFields) {
        if (name === "date") intl["dateStyle"] = "medium";
        else if (name === "time") intl["timeStyle"] = "medium";
        else Object.assign(intl, { dateStyle: "medium", timeStyle: "short" });
      }
      const date = new Date(input as string);
      if (Number.isNaN(date.getTime())) throw new RangeError("Invalid date");
      return new Intl.DateTimeFormat(locale, intl as Intl.DateTimeFormatOptions).format(date);
    }
    case "relativetime": {
      const { unit, ...rest } = options;
      return new Intl.RelativeTimeFormat(locale, rest as Intl.RelativeTimeFormatOptions).format(Number(input), unit as Intl.RelativeTimeFormatUnit);
    }
    default:
      return input;
  }
}

function isNumericLiteral(value: string): boolean {
  return value.trim() === value && value !== "" && Number.isFinite(Number(value)) && !/^0[box]/i.test(value);
}

/** Whether a selector's value matches a variant key, as Paraglide's compiled condition does. */
function matches(evaluator: Evaluator, selector: string, key: string): boolean {
  const d = evaluator.declarations.find((x) => x.name === selector);
  const value = evaluator.value(selector);
  // An input, or an un-annotated alias of one, holds the raw value: numbers match numerically.
  const raw = !d || d.type === "input-variable" || !d.value.annotation;
  if (raw) {
    // Paraglide: (x === 0 || x === "0")
    if (isNumericLiteral(key)) return value === Number(key) || value === key;
    return value === key;
  }
  return String(value) === key;
}

/** Index of the variant Paraglide would use; undefined if none matches. */
export function selectVariant(declarations: Declaration[], selectors: string[], variants: Variant[], locale: string, inputs: Record<string, unknown>): number | undefined {
  const evaluator = new Evaluator(declarations, inputs, locale);
  return pick(evaluator, selectors, variants);
}

function pick(evaluator: Evaluator, selectors: string[], variants: Variant[]): number | undefined {
  if (selectors.length === 0) return variants.length ? 0 : undefined;
  // Literal matches are preferred, selector by selector; ties keep their order.
  const rank = (v: Variant) => selectors.map((s) => ((v.match[s] ?? "*") === "*" ? 1 : 0));
  const order = variants
    .map((v, i) => ({ v, i, r: rank(v) }))
    .sort((a, b) => {
      for (let k = 0; k < selectors.length; k++) if (a.r[k] !== b.r[k]) return a.r[k]! - b.r[k]!;
      return a.i - b.i;
    });
  for (const { v, i } of order) {
    if (selectors.every((s) => (v.match[s] ?? "*") === "*" || matches(evaluator, s, v.match[s]!))) return i;
  }
  return undefined;
}

/** Renders a message for the preview. Texts that don't parse render as they are. */
export function evaluate(args: {
  key: string;
  declarations: Declaration[];
  selectors: string[];
  variants: Variant[];
  locale: string;
  inputs: Record<string, unknown>;
}): Preview {
  const { key, declarations, selectors, variants, locale, inputs } = args;
  const evaluator = new Evaluator(declarations, inputs, locale);
  const index = pick(evaluator, selectors, variants);
  if (index === undefined) return { parts: [{ type: "text", value: key }], variant: undefined, error: evaluator.error };
  let pattern: Pattern;
  try {
    pattern = textToPattern(variants[index]!.text);
  } catch {
    return { parts: [{ type: "text", value: variants[index]!.text }], variant: index, error: evaluator.error };
  }
  const parts: PreviewPart[] = [];
  for (const node of pattern) {
    if (node.type === "text") parts.push({ type: "text", value: node.value });
    else if (node.type === "expression") {
      const name = node.arg.type === "variable-reference" ? node.arg.name : "";
      const value = evaluator.expression(node);
      parts.push({ type: "value", name, value: value === undefined || value === null ? `{${name}}` : String(value), missing: value === undefined || value === null });
    } else {
      parts.push({ type: "markup", kind: node.type === "markup-start" ? "start" : node.type === "markup-end" ? "end" : "standalone", name: node.name });
    }
  }
  return { parts, variant: index, error: evaluator.error };
}

export function previewText(preview: Preview): string {
  return preview.parts.map((p) => (p.type === "markup" ? "" : p.value)).join("");
}

/** Formats one value with an annotation, as Paraglide would; for the format editor's preview. */
export function formatWith(annotation: Annotation, locale: string, input: unknown, inputs: Record<string, unknown> = {}): { value: string; error?: string } {
  const evaluator = new Evaluator([], inputs, locale);
  const value = evaluator.call(annotation, input);
  return { value: String(value ?? ""), error: evaluator.error };
}
