/**
 * Creating keys: what a typed key path means for the JSON structure (which
 * levels exist, which are new, what is in the way), and the shape of a new
 * message (plain, by count, by rank, by value) in every language at once.
 */

import type { Cell, CreateKey, Declaration, MessageDraft, Variant } from "./types.ts";
import {
  addExact,
  draftVariables,
  flatten,
  isFallback,
  makePlural,
  makeSelect,
  plainDraft,
  representative,
  selectorInfo,
  settleDeclarations,
  type Bundle,
} from "./message.ts";
import { formatOption, nodeToText, tokenize, type Expression, type Markup, type Option } from "./text.ts";

/** Variable names: what Paraglide turns into an input property. */
export const VARIABLE_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

// ---------------------------------------------------------------------------
// Key paths

/** One level of a key: letters, digits, _ and -. */
const SEGMENT = /^[\p{L}\p{N}_-]+$/u;

export type KeyIndex = {
  keys: Set<string>;
  /** Every namespace with the number of keys below it. */
  folders: Map<string, number>;
};

export function indexKeys(keys: Iterable<string>): KeyIndex {
  const index: KeyIndex = { keys: new Set(keys), folders: new Map() };
  for (const key of index.keys) {
    for (let at = key.indexOf("."); at !== -1; at = key.indexOf(".", at + 1)) {
      const path = key.slice(0, at);
      index.folders.set(path, (index.folders.get(path) ?? 0) + 1);
    }
  }
  return index;
}

export type KeyError =
  | { code: "empty" }
  /** "a..b", ".a" or "a.": a level without a name. */
  | { code: "empty_level" }
  | { code: "invalid_level"; level: string }
  | { code: "exists" };

export type KeyCheck = {
  error: KeyError | undefined;
  /** The levels typed so far, outermost first; the last one is the key itself. */
  levels: { name: string; path: string; exists: boolean }[];
  /** The closest level above that is a text of its own: the new key is written next to it, as "text.key". */
  underText: string | undefined;
  /** Keys below a folder with the new key's name. The folder is rewritten with dotted names to make room. */
  overFolder: number;
};

/** What a person types as a key, made into one: spaces become "_". */
export function normalizeKey(input: string): string {
  return input.trimStart().replace(/\s+/g, "_");
}

/** A key made from a text, for lists of words: "Spara ändringar {name}" → "spara_andringar". */
export function keyFromText(text: string): string {
  return tokenize(text)
    .map((t) => (t.kind === "text" ? t.raw : " "))
    .join("")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 5)
    .join("_");
}

export function checkKey(key: string, index: KeyIndex): KeyCheck {
  const names = key.split(".");
  const levels = names.map((name, i) => {
    const path = names.slice(0, i + 1).join(".");
    return { name, path, exists: index.folders.has(path) || index.keys.has(path) };
  });
  let error: KeyError | undefined;
  const bad = names.find((n) => n !== "" && (!SEGMENT.test(n) || n === "__proto__"));
  if (key === "") error = { code: "empty" };
  else if (bad !== undefined) error = { code: "invalid_level", level: bad };
  else if (names.includes("")) error = { code: "empty_level" };
  else if (index.keys.has(key)) error = { code: "exists" };
  const underText = levels.slice(0, -1).findLast((l) => index.keys.has(l.path))?.path;
  return { error, levels, underText, overFolder: index.folders.get(key) ?? 0 };
}

/** A path and everything below it: the key itself (if it is one) and the keys "path.…". */
export function keysUnder(path: string, keys: Iterable<string>): string[] {
  return [...keys].filter((k) => k === path || k.startsWith(`${path}.`));
}

/** What renaming a key or a folder does to the keys: each key under `from` with `from` replaced by `to`. */
export function renamePlan(from: string, to: string, keys: Iterable<string>): { from: string; to: string }[] {
  return keysUnder(from, keys).map((key) => ({ from: key, to: to + key.slice(from.length) }));
}

/** Folders to continue a half-typed key with: those on the same level first, then any whose path contains it. */
export function suggestFolders(input: string, index: KeyIndex, limit = 8): string[] {
  const typed = input.toLowerCase();
  const at = typed.lastIndexOf(".");
  const parent = typed.slice(0, at + 1);
  const all = [...index.folders.keys()].sort();
  const next = all.filter((f) => f.toLowerCase().startsWith(typed) && !f.slice(parent.length).includes("."));
  const rest = typed.slice(at + 1).length < 2 ? [] : all.filter((f) => f.toLowerCase().includes(typed) && !next.includes(f));
  return [...next, ...rest].slice(0, limit);
}

/** The pathPattern that holds most keys closest to a new one, so it lands in the same file as its neighbours. */
export function nearestSource(key: string, entries: { key: string; source?: string }[]): string | undefined {
  const names = key.split(".").slice(0, -1);
  for (let depth = names.length; depth > 0; depth--) {
    const prefix = `${names.slice(0, depth).join(".")}.`;
    const counts = new Map<string, number>();
    for (const e of entries) if (e.source && e.key.startsWith(prefix)) counts.set(e.source, (counts.get(e.source) ?? 0) + 1);
    if (counts.size) return [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The shape of a new message

export type VariationKind = "plain" | "plural" | "ordinal" | "select";

export type Variation = {
  kind: VariationKind;
  /** The variable the app passes in, e.g. "count". */
  input: string;
  /** select: the values that get a text of their own. */
  values: string[];
  /** plural and ordinal: numbers that get a text of their own, e.g. "0". */
  exact: string[];
};

/**
 * A variant by what it means rather than by its selectors' names:
 * "plural:one", "value:0", "" for the fallback. The same case keeps its id
 * when its variable is renamed or other cases come and go.
 */
export function caseId(variant: Variant, selectors: string[], declarations: Declaration[]): string {
  if (isFallback(variant, selectors)) return "";
  return selectors
    .flatMap((s) => {
      const value = variant.match[s] ?? "*";
      return value === "*" ? [] : [`${selectorInfo(s, declarations).kind}:${value}`];
    })
    .sort()
    .join("|");
}

/** Texts by language and caseId, kept (with `remember`, before a change of shape) for cases that are gone for now, so going back brings them back. */
export type Remembered = Record<string, Record<string, string>>;

export function remember(bundle: Bundle, before: Remembered = {}): Remembered {
  const out: Remembered = { ...before };
  for (const [locale, draft] of Object.entries(bundle.messages)) {
    const fallback = representative(draft.variants, draft.selectors)?.text ?? "";
    const texts = { ...out[locale] };
    for (const v of draft.variants) {
      const id = caseId(v, draft.selectors, bundle.declarations);
      // A copy of the fallback was never written for the case.
      if (id === "") continue;
      if (v.text && v.text !== fallback) texts[id] = v.text;
      else delete texts[id];
    }
    out[locale] = texts;
  }
  return out;
}

/**
 * Gives every language the cases of a variation, keeping the texts of cases
 * it already had (or had before: `remembered`). New plural forms and values
 * start from the general text; exact numbers start empty, since they are there
 * to say something else ("Your cart is empty"), unless the key is in use
 * (`exactStart` general). Derived variables the texts show are kept.
 */
export function shape(bundle: Bundle, variation: Variation, remembered: Remembered = {}, exactStart: "empty" | "general" = "empty"): Bundle {
  const { kind, input, values, exact } = variation;
  const current = (locale: string, id: string) => {
    const draft = bundle.messages[locale]!;
    return draft.variants.find((v) => caseId(v, draft.selectors, bundle.declarations) === id)?.text;
  };
  const texts = Object.values(bundle.messages).map((d) => ({ selectors: [], variants: d.variants }));
  const flat: Bundle = {
    declarations: settleDeclarations(bundle.declarations, texts).filter((d) => d.type === "local-variable"),
    messages: Object.fromEntries(Object.entries(bundle.messages).map(([l, d]) => [l, flatten(d)])),
  };
  let next: Bundle = flat;
  if (kind === "select") next = makeSelect(flat, input, values);
  if (kind === "plural" || kind === "ordinal") {
    next = makePlural(flat, input, kind === "ordinal");
    for (const n of exact) next = addExact(next, input, n, Object.keys(next.messages));
  }
  const messages = Object.fromEntries(
    Object.entries(next.messages).map(([locale, draft]) => [
      locale,
      {
        ...draft,
        variants: draft.variants.map((v) => {
          const id = caseId(v, draft.selectors, next.declarations);
          if (id === "") return v;
          const start = exactStart === "empty" && kind !== "select" && id.startsWith("value:") ? "" : v.text;
          return { ...v, text: current(locale, id) ?? remembered[locale]?.[id] ?? start };
        }),
      },
    ]),
  );
  return { declarations: next.declarations, messages };
}

/** Renames a variable in a text: placeholders, and options that read it ($name). */
export function renameInText(text: string, from: string, to: string): string {
  const options = (list: Option[]) =>
    list.map((o): Option => (o.value.type === "variable-reference" && o.value.name === from ? { ...o, value: { ...o.value, name: to } } : o));
  return tokenize(text)
    .map((t) => {
      if (t.kind === "expression") {
        const { arg, annotation } = t.node;
        const reads = (arg.type === "variable-reference" && arg.name === from) || annotation?.options.some((o) => formatOption(o).endsWith(`=$${from}`));
        if (!reads) return t.raw;
        const node: Expression = {
          ...t.node,
          arg: arg.type === "variable-reference" && arg.name === from ? { ...arg, name: to } : arg,
          ...(annotation ? { annotation: { ...annotation, options: options(annotation.options) } } : {}),
        };
        return nodeToText(node);
      }
      if (t.kind === "markup" && t.node.options?.some((o) => o.value.type === "variable-reference" && o.value.name === from)) {
        const node: Markup = { ...t.node, options: options(t.node.options) };
        return nodeToText(node);
      }
      return t.raw;
    })
    .join("");
}

/** Variables the texts themselves use (not the variation), in order of appearance. */
export function textInputs(bundle: Bundle): string[] {
  return [...new Set(Object.values(bundle.messages).flatMap((d) => draftVariables({ variants: d.variants }, [])))];
}

/**
 * Varies on another variable. A new name renames the old one in the texts too;
 * one the texts already use only takes over the variation.
 */
export function revary(bundle: Bundle, from: Variation, input: string, remembered: Remembered = {}): Bundle {
  const rename = input !== from.input && !textInputs(bundle).includes(input);
  const renamed: Bundle = rename
    ? {
        ...bundle,
        messages: Object.fromEntries(
          Object.entries(bundle.messages).map(([l, d]) => [l, { ...d, variants: d.variants.map((v) => ({ ...v, text: renameInText(v.text, from.input, input) })) }]),
        ),
      }
    : bundle;
  return shape(renamed, { ...from, input }, remembered);
}

const DEFAULT_INPUT: Record<VariationKind, string> = { plain: "", plural: "count", ordinal: "place", select: "type" };
const COUNT_LIKE = /count|antal|num|total|amount|qty|quantity|place|rank|^n$/i;

/** The variable a variation most likely means: one the texts already have, or the usual name. */
export function guessInput(kind: VariationKind, variables: string[]): string {
  if (kind === "plural" || kind === "ordinal") {
    return variables.find((v) => COUNT_LIKE.test(v)) ?? (variables.length === 1 ? variables[0]! : DEFAULT_INPUT[kind]);
  }
  return DEFAULT_INPUT[kind];
}

/** A draft as the cell it will be, for components that show saved entries. Tolerates half-typed texts. */
export function draftToCell(draft: MessageDraft, declarations: Declaration[]): Cell {
  if (draft.selectors.length === 0) {
    const text = draft.variants[0]?.text ?? "";
    return { text, editable: true, variables: draftVariables({ text }, declarations) };
  }
  return {
    text: representative(draft.variants, draft.selectors)?.text ?? "",
    editable: true,
    variables: draftVariables(draft, declarations),
    selectors: draft.selectors,
    variants: draft.variants,
  };
}

/**
 * What is written for a new key: the languages that have a text (the rest
 * stay missing, so they show up as work to do), or an empty base text when
 * none has. Only variables the written texts use are declared.
 */
export function toCreate(key: string, bundle: Bundle, baseLocale: string): CreateKey {
  const filled = Object.entries(bundle.messages).filter(([, d]) => d.variants.some((v) => v.text.trim() !== ""));
  const messages = filled.length ? Object.fromEntries(filled) : { [baseLocale]: bundle.messages[baseLocale] ?? plainDraft("") };
  const locals = bundle.declarations.filter((d) => d.type === "local-variable");
  const settled = settleDeclarations(locals, Object.values(messages));
  return { key, messages, declarations: [...settled.filter((d) => d.type === "input-variable"), ...settled.filter((d) => d.type === "local-variable")] };
}

// ---------------------------------------------------------------------------
// Pasting a list

/**
 * Clipboard text from a spreadsheet as rows of cells. Quoted cells ("a ""b""")
 * may hold line breaks and tabs. Undefined when it is a single value: an ordinary paste.
 */
export function parsePaste(text: string): string[][] | undefined {
  const source = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!/[\t\n]/.test(source)) return undefined;
  const rows: string[][] = [[]];
  let i = 0;
  while (i <= source.length) {
    let cell = "";
    const quoted = source[i] === '"' ? /^"((?:[^"]|"")*)"(?=[\t\n]|$)/.exec(source.slice(i)) : null;
    if (quoted) {
      cell = quoted[1]!.replaceAll('""', '"');
      i += quoted[0].length;
    } else {
      const end = /[\t\n]/.exec(source.slice(i));
      const stop = end ? i + end.index : source.length;
      cell = source.slice(i, stop);
      i = stop;
    }
    rows.at(-1)!.push(cell);
    if (source[i] === "\n") rows.push([]);
    i++;
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}
