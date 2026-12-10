/**
 * What a message's variables and variants mean, in the terms Paraglide JS
 * compiles them by, so the UI can explain them and build them without anyone
 * reading the MessageFormat docs:
 *
 * - A *selector* picks a variant. It is an input (`unit` → `unit=kg`), an
 *   alias of one (`countExact = count` → `countExact=0`, an exact number), or a
 *   plural local (`countPlural = count: plural` → `countPlural=one`, a CLDR
 *   category; `type=ordinal` for 1st/2nd/3rd).
 * - Variants are tried with literal matches first; the first that matches wins.
 *   One with only `*` is the fallback. Without one, Paraglide shows the key.
 */

import type { Declaration, MessageDraft, Variant } from "./types.ts";
import { patternVariables, textToPattern, tokenize, type Annotation, type Expression, type Pattern } from "./text.ts";

/** Formatter names Paraglide JS compiles (anything else is printed unformatted, with a warning). */
export const PARAGLIDE_FUNCTIONS = ["number", "plural", "datetime", "date", "time", "relativetime", "icu:pound"] as const;

export const CATEGORY_ORDER = ["zero", "one", "two", "few", "many", "other"] as const;

export const RELATIVE_TIME_UNITS = ["second", "minute", "hour", "day", "week", "month", "quarter", "year"] as const;

// ---------------------------------------------------------------------------
// Plural rules

function pluralRules(locale: string, ordinal: boolean): Intl.PluralRules {
  try {
    return new Intl.PluralRules(locale.replace(/_/g, "-"), { type: ordinal ? "ordinal" : "cardinal" });
  } catch {
    return new Intl.PluralRules("en", { type: ordinal ? "ordinal" : "cardinal" });
  }
}

/** The plural categories a language uses, in CLDR order, e.g. en ordinal → one, two, few, other. */
export function pluralCategories(locale: string, ordinal: boolean): string[] {
  const found = pluralRules(locale, ordinal).resolvedOptions().pluralCategories as string[];
  return CATEGORY_ORDER.filter((c) => found.includes(c));
}

const exampleCache = new Map<string, number[]>();

/** Numbers that fall in a category, e.g. (en, ordinal, "two") → 2, 22, 32, 42. */
export function categoryExamples(locale: string, ordinal: boolean, category: string, count = 4): number[] {
  const key = `${locale}\0${ordinal}\0${category}\0${count}`;
  const cached = exampleCache.get(key);
  if (cached) return cached;
  const rules = pluralRules(locale, ordinal);
  const found: number[] = [];
  for (let n = 0; n <= 1_000_000 && found.length < count; n = n < 1000 ? n + 1 : n * 10) {
    if (rules.select(n) === category) found.push(n);
  }
  // Some categories only hold fractions (e.g. "many" in some languages).
  for (const n of [0.5, 1.5, 2.5, 0.1, 1.1]) if (found.length < count && rules.select(n) === category) found.push(n);
  exampleCache.set(key, found);
  return found;
}

// ---------------------------------------------------------------------------
// Selectors and variables

export type SelectorKind =
  /** A CLDR plural category: one, few, other… */
  | "plural"
  /** An ordinal category: 1st, 2nd, 3rd… */
  | "ordinal"
  /** The value itself: an exact number (0) or a text (kg). */
  | "value"
  /** The result of another formatter, compared as text. */
  | "other";

export type SelectorInfo = {
  name: string;
  kind: SelectorKind;
  /** The input it reads, e.g. "count" for countPlural; undefined if it reads none. */
  input: string | undefined;
  /** ICU plural offset. */
  offset: number;
};

function localOf(name: string, declarations: Declaration[]) {
  const d = declarations.find((d) => d.name === name && d.type === "local-variable");
  return d?.type === "local-variable" ? d : undefined;
}

/** How a selector picks: follows derived variables back to the input they read. */
export function selectorInfo(name: string, declarations: Declaration[]): SelectorInfo {
  let current = name;
  let plural: { ordinal: boolean; offset: number } | undefined;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const local = localOf(current, declarations);
    if (!local) {
      if (plural) return { name, kind: plural.ordinal ? "ordinal" : "plural", input: current, offset: plural.offset };
      return { name, kind: "value", input: current, offset: 0 };
    }
    const { arg, annotation } = local.value;
    if (arg.type !== "variable-reference") break;
    if (annotation?.name === "plural" && !plural) {
      const option = (o: string) => {
        const v = annotation.options.find((x) => x.name === o)?.value;
        return v?.type === "literal" ? v.value : undefined;
      };
      plural = { ordinal: option("type") === "ordinal", offset: Number(option("offset") ?? 0) || 0 };
    } else if (annotation) {
      return { name, kind: "other", input: arg.name, offset: 0 };
    }
    current = arg.name;
  }
  return { name, kind: "other", input: undefined, offset: 0 };
}

/** The input variables a variable depends on, through derived variables and $options. */
export function inputsOf(name: string, declarations: Declaration[], seen = new Set<string>()): string[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const local = localOf(name, declarations);
  if (!local) return [name];
  const refs: string[] = [];
  if (local.value.arg.type === "variable-reference") refs.push(local.value.arg.name);
  for (const o of local.value.annotation?.options ?? []) if (o.value.type === "variable-reference") refs.push(o.value.name);
  return [...new Set(refs.flatMap((r) => inputsOf(r, declarations, seen)))];
}

/** Input variables a message reads: in its texts, its selectors, and the derived variables those use. */
export function draftVariables(draft: { selectors?: string[]; variants?: { text: string }[]; text?: string }, declarations: Declaration[]): string[] {
  const names = new Set<string>();
  const add = (n: string) => inputsOf(n, declarations).forEach((i) => names.add(i));
  const texts = draft.variants ? draft.variants.map((v) => v.text) : [draft.text ?? ""];
  for (const text of texts) {
    try {
      patternVariables(textToPattern(text)).forEach(add);
    } catch {
      // Half-typed text: count what can be read.
      for (const t of tokenize(text)) if (t.kind === "expression") patternVariables([t.node]).forEach(add);
    }
  }
  for (const s of draft.selectors ?? []) add(s);
  return [...names];
}

/** Every variable name a message refers to directly: in texts, $options and selectors. */
function directReferences(draft: MessageDraft): string[] {
  const names = new Set<string>(draft.selectors);
  for (const v of draft.variants) {
    try {
      patternVariables(textToPattern(v.text)).forEach((n) => names.add(n));
    } catch {
      // ignored: the save validates the text
    }
  }
  return [...names];
}

/**
 * The declarations a set of messages needs: the given ones, plus an input for
 * every name used but not declared, minus the variables nothing uses any more.
 * (A stale derived variable makes the plugin write every language as a variant
 * array; a stale input stays a required argument of the message function.)
 */
export function settleDeclarations(declarations: Declaration[], messages: MessageDraft[]): Declaration[] {
  const used = new Set<string>();
  const visit = (name: string) => {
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
  const added = [...used].filter((n) => !declared.has(n)).map((name): Declaration => ({ type: "input-variable", name }));
  return [...kept, ...added];
}

/** A name not yet taken by a variable: base, base2, base3… */
export function freeName(base: string, declarations: Declaration[]): string {
  const taken = new Set(declarations.map((d) => d.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

// ---------------------------------------------------------------------------
// Variants

/**
 * True for the variant used when nothing else matches: `*` on every selector.
 * "other" counts too: it is the plural category every language has, and files
 * often write `countPlural=other` for the fallback.
 */
export function isFallback(variant: Variant, selectors: string[]): boolean {
  return selectors.every((s) => {
    const value = variant.match[s] ?? "*";
    return value === "*" || value === "other";
  });
}

/** Display order: exact values first, then plural categories in CLDR order, then the fallback. */
export function sortVariants(variants: Variant[], selectors: string[], declarations: Declaration[]): Variant[] {
  const kinds = selectors.map((s) => selectorInfo(s, declarations).kind);
  const rank = (v: Variant) =>
    selectors.map((s, i) => {
      const value = v.match[s] ?? "*";
      if (value === "*") return 100;
      const k = kinds[i];
      if (k === "plural" || k === "ordinal") {
        const at = (CATEGORY_ORDER as readonly string[]).indexOf(value);
        return at === -1 ? 0 : 10 + at;
      }
      return 0;
    });
  return variants
    .map((variant, index) => ({ variant, index, rank: rank(variant) }))
    .sort((a, b) => {
      for (let i = 0; i < selectors.length; i++) {
        const d = a.rank[i]! - b.rank[i]!;
        if (d) return d;
      }
      return a.index - b.index;
    })
    .map((x) => x.variant);
}

/** The variant that stands for the message: the fallback, else the first. */
export function representative(variants: Variant[], selectors: string[]): Variant | undefined {
  return variants.find((v) => isFallback(v, selectors)) ?? variants[0];
}

/** A message with the same shape in another language, with empty texts, adapted to that language's plural categories. */
export function skeletonFor(base: MessageDraft, declarations: Declaration[], locale: string): MessageDraft {
  if (base.selectors.length === 0) return { selectors: [], variants: [{ match: {}, text: "" }] };
  const infos = base.selectors.map((s) => selectorInfo(s, declarations));
  const categories = new Map(
    infos.filter((i) => i.kind === "plural" || i.kind === "ordinal").map((i) => [i.name, pluralCategories(locale, i.kind === "ordinal")]),
  );
  const variants: Variant[] = [];
  const has = (match: Record<string, string>) =>
    variants.some((v) => base.selectors.every((s) => (v.match[s] ?? "*") === (match[s] ?? "*")));
  for (const v of base.variants) {
    // Categories the language doesn't have would never match.
    const fits = [...categories].every(([s, cats]) => {
      const value = v.match[s] ?? "*";
      return value === "*" || cats.includes(value) || !(CATEGORY_ORDER as readonly string[]).includes(value);
    });
    if (fits && !has(v.match)) variants.push({ match: { ...v.match }, text: "" });
  }
  for (const [s, cats] of categories) {
    for (const c of cats) {
      if (c === "other") continue;
      const match = Object.fromEntries(base.selectors.map((x) => [x, x === s ? c : "*"]));
      if (!has(match)) variants.push({ match, text: "" });
    }
  }
  if (!variants.some((v) => isFallback(v, base.selectors))) variants.push({ match: Object.fromEntries(base.selectors.map((s) => [s, "*"])), text: "" });
  return { selectors: [...base.selectors], variants: sortVariants(variants, base.selectors, declarations) };
}

/** A plain message as a draft. */
export function plainDraft(text: string): MessageDraft {
  return { selectors: [], variants: [{ match: {}, text }] };
}

export type Bundle = { declarations: Declaration[]; messages: Record<string, MessageDraft> };

function withVariable(declarations: Declaration[], input: string): Declaration[] {
  return declarations.some((d) => d.name === input) ? declarations : [...declarations, { type: "input-variable", name: input }];
}

/** Adds a selector to a message: its variants match anything on it, plus one variant per new value (copying the fallback's text). */
function addSelector(draft: MessageDraft, selector: string, values: string[], first = false): MessageDraft {
  const selectors = draft.selectors.includes(selector) ? draft.selectors : first ? [selector, ...draft.selectors] : [...draft.selectors, selector];
  const fallback = representative(draft.variants, draft.selectors);
  const variants = draft.variants.map((v) => ({ ...v, match: { ...v.match, [selector]: v.match[selector] ?? "*" } }));
  for (const value of values) {
    const match = { ...Object.fromEntries(selectors.map((s) => [s, "*"])), [selector]: value };
    if (!variants.some((v) => selectors.every((s) => (v.match[s] ?? "*") === match[s]))) variants.push({ match, text: fallback?.text ?? "" });
  }
  return { selectors, variants };
}

/**
 * Varies every language of a key by the plural category of a number:
 * declares `{input}Plural = input: plural` (or `{input}Ordinal`, type=ordinal)
 * and gives each language a variant per category it uses, starting from its current text.
 */
export function makePlural(bundle: Bundle, input: string, ordinal: boolean): Bundle & { selector: string } {
  let declarations = withVariable(bundle.declarations, input);
  const existing = declarations.find((d) => {
    if (d.type !== "local-variable") return false;
    const info = selectorInfo(d.name, declarations);
    return info.input === input && info.kind === (ordinal ? "ordinal" : "plural") && info.offset === 0;
  });
  const selector = existing?.name ?? freeName(`${input}${ordinal ? "Ordinal" : "Plural"}`, declarations);
  if (!existing) {
    declarations = [
      ...declarations,
      {
        type: "local-variable",
        name: selector,
        value: {
          type: "expression",
          arg: { type: "variable-reference", name: input },
          annotation: { type: "function-reference", name: "plural", options: ordinal ? [{ name: "type", value: { type: "literal", value: "ordinal" } }] : [] },
        },
      },
    ];
  }
  const messages = Object.fromEntries(
    Object.entries(bundle.messages).map(([locale, draft]) => {
      const cats = pluralCategories(locale, ordinal).filter((c) => c !== "other");
      return [locale, sortDraft(addSelector(draft, selector, cats), declarations)];
    }),
  );
  return { declarations, messages, selector };
}

/** Varies every language of a key by the value of a variable, e.g. unit = kg, l, st, with a fallback for others. */
export function makeSelect(bundle: Bundle, input: string, values: string[]): Bundle {
  const declarations = withVariable(bundle.declarations, input);
  const messages = Object.fromEntries(
    Object.entries(bundle.messages).map(([locale, draft]) => [locale, sortDraft(addSelector(draft, input, values), declarations)]),
  );
  return { declarations, messages };
}

/**
 * An exact-number case (e.g. 0 → "Your cart is empty") for one or all
 * languages. On a plural, Paraglide compares categories ("one"), never
 * numbers, so the number goes on an alias of the input: `countExact = count`.
 */
export function addExact(bundle: Bundle, input: string, value: string, locales: string[]): Bundle & { selector: string } {
  let declarations = withVariable(bundle.declarations, input);
  // An input selected directly already matches numbers.
  const direct = locales.every((l) => bundle.messages[l]?.selectors.includes(input));
  let selector = input;
  if (!direct) {
    const alias = declarations.find((d) => d.type === "local-variable" && d.value.arg.type === "variable-reference" && d.value.arg.name === input && !d.value.annotation);
    selector = alias?.name ?? freeName(`${input}Exact`, declarations);
    if (!alias) declarations = [...declarations, { type: "local-variable", name: selector, value: { type: "expression", arg: { type: "variable-reference", name: input } } }];
  }
  const messages = { ...bundle.messages };
  for (const locale of locales) {
    const draft = messages[locale];
    if (draft) messages[locale] = sortDraft(addSelector(draft, selector, [value], true), declarations);
  }
  return { declarations, messages, selector };
}

/** Removes a selector from a message, keeping one variant per remaining combination (the one that matched anything on it). */
export function removeSelector(draft: MessageDraft, selector: string): MessageDraft {
  const selectors = draft.selectors.filter((s) => s !== selector);
  const keep = draft.variants.filter((v) => (v.match[selector] ?? "*") === "*");
  const variants = keep.map((v) => ({ text: v.text, match: Object.fromEntries(selectors.map((s) => [s, v.match[s] ?? "*"])) }));
  if (variants.length === 0) variants.push({ match: Object.fromEntries(selectors.map((s) => [s, "*"])), text: representative(draft.variants, draft.selectors)?.text ?? "" });
  if (selectors.length === 0) return plainDraft(representative(variants, [])?.text ?? "");
  return { selectors, variants };
}

/** A message without variants: the fallback's text. */
export function flatten(draft: MessageDraft): MessageDraft {
  return plainDraft(representative(draft.variants, draft.selectors)?.text ?? "");
}

export function sortDraft(draft: MessageDraft, declarations: Declaration[]): MessageDraft {
  return { selectors: draft.selectors, variants: sortVariants(draft.variants, draft.selectors, declarations) };
}

// ---------------------------------------------------------------------------
// Problems Paraglide would trip over, or that read wrong

export type MessageProblem =
  /** No variant matches anything: Paraglide shows the key for unmatched values. */
  | { code: "no_fallback" }
  /** The language has plural categories no variant covers (they fall back). */
  | { code: "plural_gap"; selector: string; categories: string[] }
  /** A number on a plural selector never matches: plural gives categories. */
  | { code: "number_on_plural"; selector: string; value: string }
  /** Paraglide doesn't know the formatter and prints the value unformatted. */
  | { code: "unknown_function"; name: string }
  /** relativetime needs a unit. */
  | { code: "relativetime_unit" }
  /** Two variants match the same values; the second is never used. */
  | { code: "duplicate_variant"; match: string };

function annotationsIn(text: string): Annotation[] {
  if (!text.includes("{")) return [];
  return tokenize(text).flatMap((t) => (t.kind === "expression" && t.node.annotation ? [t.node.annotation] : []));
}

function annotationProblems(annotation: Annotation): MessageProblem[] {
  if (!(PARAGLIDE_FUNCTIONS as readonly string[]).includes(annotation.name)) return [{ code: "unknown_function", name: annotation.name }];
  if (annotation.name === "relativetime" && !annotation.options.some((o) => o.name === "unit")) return [{ code: "relativetime_unit" }];
  return [];
}

/** What's wrong with a language's message, in terms the UI explains. */
export function messageProblems(
  cell: { text: string; selectors?: string[]; variants?: Variant[] },
  declarations: Declaration[],
  locale: string,
): MessageProblem[] {
  const problems: MessageProblem[] = [];
  const texts = cell.variants ? cell.variants.map((v) => v.text) : [cell.text];
  const seenFunctions = new Set<string>();
  const add = (p: MessageProblem) => {
    const key = JSON.stringify(p);
    if (!seenFunctions.has(key)) {
      seenFunctions.add(key);
      problems.push(p);
    }
  };
  for (const text of texts) for (const a of annotationsIn(text)) annotationProblems(a).forEach(add);
  const selectors = cell.selectors ?? [];
  // Derived variables the message reads.
  const locals = new Set<string>();
  const visit = (name: string) => {
    const local = localOf(name, declarations);
    if (!local || locals.has(name)) return;
    locals.add(name);
    if (local.value.annotation) annotationProblems(local.value.annotation).forEach(add);
    if (local.value.arg.type === "variable-reference") visit(local.value.arg.name);
  };
  selectors.forEach(visit);
  for (const text of texts) for (const t of tokenize(text)) if (t.kind === "expression" && t.node.arg.type === "variable-reference") visit(t.node.arg.name);

  if (!cell.variants || selectors.length === 0) return problems;
  if (!cell.variants.some((v) => isFallback(v, selectors))) add({ code: "no_fallback" });
  const seen = new Set<string>();
  for (const v of cell.variants) {
    const key = selectors.map((s) => `${s}=${v.match[s] ?? "*"}`).join(", ");
    if (seen.has(key)) add({ code: "duplicate_variant", match: key });
    seen.add(key);
  }
  for (const s of selectors) {
    const info = selectorInfo(s, declarations);
    if (info.kind !== "plural" && info.kind !== "ordinal") continue;
    for (const v of cell.variants) {
      const value = v.match[s] ?? "*";
      if (value !== "*" && !(CATEGORY_ORDER as readonly string[]).includes(value)) add({ code: "number_on_plural", selector: s, value });
    }
    const covered = new Set(cell.variants.map((v) => v.match[s] ?? "*"));
    const gaps = pluralCategories(locale, info.kind === "ordinal").filter((c) => c !== "other" && !covered.has(c));
    if (gaps.length) add({ code: "plural_gap", selector: s, categories: gaps });
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Declarations as the JSON files write them

export function expressionToText(value: Expression): string {
  const arg = value.arg.type === "variable-reference" ? value.arg.name : `"${value.arg.value.replace(/[\\"]/g, "\\$&")}"`;
  if (!value.annotation) return arg;
  const options = value.annotation.options.map((o) => ` ${o.name}=${o.value.type === "literal" ? o.value.value : `$${o.value.name}`}`).join("");
  return `${arg}: ${value.annotation.name}${options}`;
}

/** "input count", "local countPlural = count: plural" */
export function declarationToText(d: Declaration): string {
  return d.type === "input-variable" ? `input ${d.name}` : `local ${d.name} = ${expressionToText(d.value)}`;
}

/** Pattern of a variant's text, or undefined if the text doesn't parse. */
export function tryPattern(text: string): Pattern | undefined {
  try {
    return textToPattern(text);
  } catch {
    return undefined;
  }
}
