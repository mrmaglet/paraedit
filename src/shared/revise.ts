/**
 * Changing what an existing key varies on, in every language at once: another
 * variable name, other values or exact numbers, another kind. Unlike a new key
 * (create.ts), its texts are in use, so whatever a change doesn't concern is
 * kept as it is, and the texts it removes are reported first.
 */

import type { Declaration, Entry, MessageDraft } from "./types.ts";
import { renameInText, shape, type Variation } from "./create.ts";
import { addExact, draftVariables, freeName, isFallback, makeSelect, plainDraft, removeSelector, representative, selectorInfo, settleDeclarations, type Bundle, type SelectorInfo } from "./message.ts";
import type { Expression, Option } from "./text.ts";

/** A key's messages that can be written. */
export function entryBundle(entry: Entry): Bundle {
  return {
    declarations: entry.declarations,
    messages: Object.fromEntries(
      Object.entries(entry.cells)
        .filter(([, c]) => c.editable)
        .map(([l, c]): [string, MessageDraft] => [l, c.variants ? { selectors: c.selectors ?? [], variants: c.variants } : plainDraft(c.text)]),
    ),
  };
}

/** The variables the app passes in: those the messages read, and any others declared. */
export function bundleInputs(bundle: Bundle): string[] {
  const read = Object.values(bundle.messages).flatMap((d) => draftVariables(d, bundle.declarations));
  return [...new Set([...read, ...bundle.declarations.filter((d) => d.type === "input-variable").map((d) => d.name)])];
}

/** What the languages vary on, each selector once. */
export function bundleSelectors(bundle: Bundle): SelectorInfo[] {
  return [...new Set(Object.values(bundle.messages).flatMap((d) => d.selectors))].map((s) => selectorInfo(s, bundle.declarations));
}

/**
 * The key's variation as the form for new keys describes it; undefined when it
 * is more than that (several variables, an offset, a formatter as selector).
 * Values and numbers are those of all languages together.
 */
export function readVariation(bundle: Bundle): Variation | undefined {
  const infos = bundleSelectors(bundle);
  if (infos.length === 0) return { kind: "plain", input: "", values: [], exact: [] };
  const input = infos[0]!.input;
  if (!input || infos.some((i) => i.input !== input || i.kind === "other" || i.offset !== 0)) return undefined;
  const counts = infos.filter((i) => i.kind !== "value");
  const direct = infos.filter((i) => i.kind === "value");
  if (counts.length > 1 || direct.length > 1) return undefined;
  const own = new Set<string>();
  for (const { name } of direct) {
    for (const d of Object.values(bundle.messages)) {
      for (const v of d.variants) if (!["*", "other"].includes(v.match[name] ?? "*")) own.add(v.match[name]!);
    }
  }
  const kind = counts[0]?.kind;
  if (kind !== "plural" && kind !== "ordinal") return { kind: "select", input, values: [...own], exact: [] };
  if ([...own].some((v) => !/^-?\d+$/.test(v))) return undefined;
  return { kind, input, values: [], exact: [...own].sort((a, b) => Number(a) - Number(b)) };
}

/**
 * Renames an input everywhere in the key: texts, options, selectors, and the
 * derived variables named after it (countPlural → totalPlural). `to` must not be in use.
 */
export function renameVariable(bundle: Bundle, from: string, to: string): Bundle {
  const names = new Map([[from, to]]);
  for (const d of bundle.declarations) {
    const suffix = d.type === "local-variable" && d.name.startsWith(from) ? /^(Plural|Ordinal|Exact)\d*$/.exec(d.name.slice(from.length)) : null;
    if (!suffix) continue;
    const taken = [...bundle.declarations.map((x) => x.name), ...names.values()].map((name): Declaration => ({ type: "input-variable", name }));
    names.set(d.name, freeName(`${to}${suffix[0]}`, taken));
  }
  const name = (n: string) => names.get(n) ?? n;
  const option = (o: Option): Option => (o.value.type === "variable-reference" ? { ...o, value: { ...o.value, name: name(o.value.name) } } : o);
  const expression = (e: Expression): Expression => ({
    ...e,
    arg: e.arg.type === "variable-reference" ? { ...e.arg, name: name(e.arg.name) } : e.arg,
    ...(e.annotation ? { annotation: { ...e.annotation, options: e.annotation.options.map(option) } } : {}),
  });
  return {
    declarations: bundle.declarations.map((d) => (d.type === "input-variable" ? { ...d, name: name(d.name) } : { ...d, name: name(d.name), value: expression(d.value) })),
    messages: mapMessages(bundle, (d) => ({
      selectors: d.selectors.map(name),
      variants: d.variants.map((v) => ({
        match: Object.fromEntries(Object.entries(v.match).map(([s, value]) => [name(s), value])),
        text: [...names].reduce((text, [a, b]) => renameInText(text, a, b), v.text),
      })),
    })),
  };
}

export type Change = {
  bundle: Bundle;
  /** Texts the change removes, as they would have read after a rename. */
  lost: { locale: string; text: string }[];
};

/** Goes from the variation a key has (readVariation) to another, in every language. */
export function changeVariation(bundle: Bundle, from: Variation, to: Variation): Change {
  // A count stays the same value under another name; a count and a unit are different things.
  const related = from.kind !== "plain" && to.kind !== "plain" && (from.kind === "select") === (to.kind === "select");
  const moved = related && from.input !== to.input;
  const rename = moved && !bundleInputs(bundle).includes(to.input);
  const start = rename ? renameVariable(bundle, from.input, to.input) : bundle;
  const next = from.kind !== to.kind || (moved && !rename) ? shape(start, to, {}, "general") : changeCases(start, from, to);

  // Variables declared but not in any text are kept, except the one the key no longer varies on.
  const drafts = Object.values(next.messages);
  const read = new Set(drafts.flatMap((d) => draftVariables(d, next.declarations)));
  const kept = start.declarations.filter((d) => d.type === "input-variable" && (read.has(d.name) || d.name !== from.input));
  const settled = settleDeclarations([...kept, ...next.declarations.filter((d) => d.type === "local-variable")], drafts);
  const declarations = [...settled.filter((d) => d.type === "input-variable"), ...settled.filter((d) => d.type === "local-variable")];

  const lost = Object.entries(start.messages).flatMap(([locale, d]) => {
    const left = new Set(next.messages[locale]!.variants.map((v) => v.text));
    return [...new Set(d.variants.map((v) => v.text))].filter((text) => text.trim() && !left.has(text)).map((text) => ({ locale, text }));
  });
  return { bundle: { declarations, messages: next.messages }, lost };
}

/** Adds and removes values or exact numbers. New ones start from the general text, so the app never shows an empty one. */
function changeCases(bundle: Bundle, from: Variation, to: Variation): Bundle {
  const select = to.kind === "select";
  const [before, after] = select ? [from.values, to.values] : [from.exact, to.exact];
  const added = after.filter((v) => !before.includes(v));
  const removed = before.filter((v) => !after.includes(v));
  let next = bundle;
  if (select && added.length) next = makeSelect(next, bundleSelectors(bundle)[0]!.name, added);
  if (!select) for (const n of added) next = addExact(next, to.input, n, Object.keys(next.messages));
  if (removed.length === 0) return next;
  const { declarations } = next;
  return {
    declarations,
    messages: mapMessages(next, (draft) => {
      let d = draft;
      for (const s of draft.selectors) {
        if (selectorInfo(s, declarations).kind !== "value") continue;
        const variants = d.variants.filter((v) => !removed.includes(v.match[s] ?? "*"));
        const last = representative(d.variants, d.selectors);
        // A message needs a text: one that only had the removed cases keeps the text it would be shown with.
        if (variants.length === 0 && last) variants.push({ match: Object.fromEntries(d.selectors.map((x) => [x, "*"])), text: last.text });
        d = { ...d, variants };
        if (variants.every((v) => isFallback(v, [s]))) d = removeSelector(d, s);
      }
      return d;
    }),
  };
}

function mapMessages(bundle: Bundle, change: (draft: MessageDraft) => MessageDraft): Record<string, MessageDraft> {
  return Object.fromEntries(Object.entries(bundle.messages).map(([l, d]) => [l, change(d)]));
}
