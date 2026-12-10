import { describe, expect, test } from "bun:test";
import { patternToText, patternVariables, textToPattern, tokenize } from "../src/shared/text.ts";
import {
  addExact,
  categoryExamples,
  draftVariables,
  makePlural,
  makeSelect,
  messageProblems,
  pluralCategories,
  removeSelector,
  selectorInfo,
  settleDeclarations,
  skeletonFor,
  sortVariants,
} from "../src/shared/message.ts";
import { evaluate, formatWith, previewText } from "../src/shared/evaluate.ts";
import type { Declaration, MessageDraft } from "../src/shared/types.ts";

const input = (name: string): Declaration => ({ type: "input-variable", name });
const local = (name: string, arg: string, fn?: string, options: Record<string, string> = {}): Declaration => ({
  type: "local-variable",
  name,
  value: {
    type: "expression",
    arg: { type: "variable-reference", name: arg },
    ...(fn
      ? { annotation: { type: "function-reference", name: fn, options: Object.entries(options).map(([n, v]) => ({ name: n, value: { type: "literal", value: v } })) } }
      : {}),
  },
});

describe("message syntax: formatters and markup", () => {
  test("formatted placeholders round trip in the plugin's syntax", () => {
    for (const text of [
      "{price: number style=currency currency=SEK}",
      "Totalt {total: number style=unit unit=kilogram unitDisplay=long}",
      "{when: datetime dateStyle=long timeStyle=short}",
      "{d: relativetime unit=$unit numeric=auto}",
      "{x: number label=|two words|}",
      "Läs {#link href=|/villkor|}villkoren{/link}.{#br/}",
      "{#b}fet{/b} \\{inte\\} {n}",
    ]) {
      expect(patternToText(textToPattern(text))).toBe(text);
    }
  });

  test("lenient input is written in the plugin's form", () => {
    expect(patternToText(textToPattern("{$n :number}"))).toBe("{n: number}");
    expect(patternToText(textToPattern("{n:number style=percent}"))).toBe("{n: number style=percent}");
    expect(patternToText(textToPattern("{ $name }"))).toBe("{name}");
  });

  test("options parse to literals and variable references", () => {
    const [node] = textToPattern("{d: relativetime unit=$unit numeric=auto}");
    expect(node).toEqual({
      type: "expression",
      arg: { type: "variable-reference", name: "d" },
      annotation: {
        type: "function-reference",
        name: "relativetime",
        options: [
          { name: "unit", value: { type: "variable-reference", name: "unit" } },
          { name: "numeric", value: { type: "literal", value: "auto" } },
        ],
      },
    });
    expect(patternVariables(textToPattern("{d: relativetime unit=$unit}"))).toEqual(["d", "unit"]);
  });

  test("markup nodes", () => {
    expect(textToPattern("{#link href=|/a b|}x{/link}{#br/}")).toEqual([
      { type: "markup-start", name: "link", options: [{ name: "href", value: { type: "literal", value: "/a b" } }] },
      { type: "text", value: "x" },
      { type: "markup-end", name: "link" },
      { type: "markup-standalone", name: "br" },
    ]);
  });

  test("tokenize never throws and marks mistakes", () => {
    const kinds = tokenize("Hej {name}, {price: number style=currency currency=SEK} {#b}x{/b} {två ord} \\{ {open").map((t) => t.kind);
    expect(kinds).toEqual(["text", "expression", "text", "expression", "text", "markup", "text", "markup", "text", "error", "text", "escape", "text", "error"]);
  });
});

describe("plural rules", () => {
  test("categories per language and type", () => {
    expect(pluralCategories("sv", false)).toEqual(["one", "other"]);
    expect(pluralCategories("en", true)).toEqual(["one", "two", "few", "other"]);
    expect(pluralCategories("sv", true)).toEqual(["one", "other"]);
    expect(pluralCategories("pl", false)).toEqual(["one", "few", "many", "other"]);
  });

  test("examples", () => {
    expect(categoryExamples("en", true, "two")).toEqual([2, 22, 32, 42]);
    expect(categoryExamples("sv", false, "one")).toEqual([1]);
  });
});

// The kilopris demo messages.
const cartDeclarations = [input("count"), local("countExact", "count"), local("countPlural", "count", "plural")];
const cart: MessageDraft = {
  selectors: ["countExact", "countPlural"],
  variants: [
    { match: { countExact: "0", countPlural: "*" }, text: "Varukorgen är tom." },
    { match: { countExact: "*", countPlural: "one" }, text: "Du har en vara i varukorgen." },
    { match: { countExact: "*", countPlural: "*" }, text: "Du har {count} varor i varukorgen." },
  ],
};
const rankDeclarations = [input("place"), local("placeOrdinal", "place", "plural", { type: "ordinal" })];

describe("selectors", () => {
  test("what a selector varies on", () => {
    expect(selectorInfo("countPlural", cartDeclarations)).toMatchObject({ kind: "plural", input: "count" });
    expect(selectorInfo("countExact", cartDeclarations)).toMatchObject({ kind: "value", input: "count" });
    expect(selectorInfo("placeOrdinal", rankDeclarations)).toMatchObject({ kind: "ordinal", input: "place" });
    expect(selectorInfo("unit", [input("unit")])).toMatchObject({ kind: "value", input: "unit" });
  });

  test("variables read through derived ones", () => {
    expect(draftVariables(cart, cartDeclarations)).toEqual(["count"]);
  });

  test("display order: exact values, categories, fallback", () => {
    const shuffled = [cart.variants[2]!, cart.variants[1]!, cart.variants[0]!];
    expect(sortVariants(shuffled, cart.selectors, cartDeclarations)).toEqual(cart.variants);
  });
});

describe("preview, as Paraglide renders", () => {
  const run = (draft: MessageDraft, declarations: Declaration[], locale: string, inputs: Record<string, unknown>) =>
    previewText(evaluate({ key: "k", declarations, selectors: draft.selectors, variants: draft.variants, locale, inputs }));

  test("exact number before plural category", () => {
    expect(run(cart, cartDeclarations, "sv", { count: 0 })).toBe("Varukorgen är tom.");
    expect(run(cart, cartDeclarations, "sv", { count: 1 })).toBe("Du har en vara i varukorgen.");
    expect(run(cart, cartDeclarations, "sv", { count: 3 })).toBe("Du har 3 varor i varukorgen.");
  });

  test("ordinals", () => {
    const rank: MessageDraft = {
      selectors: ["placeOrdinal"],
      variants: [
        { match: { placeOrdinal: "one" }, text: "{place}st" },
        { match: { placeOrdinal: "two" }, text: "{place}nd" },
        { match: { placeOrdinal: "few" }, text: "{place}rd" },
        { match: { placeOrdinal: "*" }, text: "{place}th" },
      ],
    };
    expect([1, 2, 3, 4, 11, 21, 22, 23].map((place) => run(rank, rankDeclarations, "en", { place }))).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "21st", "22nd", "23rd",
    ]);
  });

  test("select with fallback", () => {
    const unit: MessageDraft = {
      selectors: ["unit"],
      variants: [
        { match: { unit: "kg" }, text: "per kilo" },
        { match: { unit: "*" }, text: "Jämförpris" },
      ],
    };
    expect(run(unit, [input("unit")], "sv", { unit: "kg" })).toBe("per kilo");
    expect(run(unit, [input("unit")], "sv", { unit: "m" })).toBe("Jämförpris");
  });

  test("no fallback shows the key", () => {
    const draft: MessageDraft = { selectors: ["unit"], variants: [{ match: { unit: "kg" }, text: "kilo" }] };
    const preview = evaluate({ key: "demo.unit", declarations: [input("unit")], selectors: draft.selectors, variants: draft.variants, locale: "sv", inputs: { unit: "l" } });
    expect(preview.variant).toBeUndefined();
  });

  test("formatters", () => {
    const plain = (text: string, inputs: Record<string, unknown>, locale = "en") => run({ selectors: [], variants: [{ match: {}, text }] }, [], locale, inputs);
    expect(plain("{p: number style=currency currency=SEK}", { p: 24.9 }, "sv")).toBe("24,90 kr");
    expect(plain("{p: number style=percent}", { p: 0.25 })).toBe("25%");
    expect(plain("{w: number style=unit unit=kilogram}", { w: 1.5 })).toBe("1.5 kg");
    expect(plain("{n: number style=integer}", { n: 2.7 })).toBe("3");
    expect(plain("{d: relativetime unit=day numeric=auto}", { d: 1 })).toBe("tomorrow");
    expect(plain("{d: datetime dateStyle=long timeZone=UTC}", { d: "2026-12-09T12:00:00Z" })).toBe("December 9, 2026");
    expect(formatWith({ type: "function-reference", name: "number", options: [{ name: "style", value: { type: "literal", value: "currency" } }, { name: "currency", value: { type: "literal", value: "nope!" } }] }, "en", 1).error).toBeTruthy();
  });
});

describe("building variants", () => {
  const bundle = { declarations: [input("count")], messages: { sv: { selectors: [], variants: [{ match: {}, text: "{count} varor" }] }, en: { selectors: [], variants: [{ match: {}, text: "{count} items" }] } } };

  test("makePlural gives each language its own categories, from its current text", () => {
    const result = makePlural(bundle, "count", false);
    expect(result.selector).toBe("countPlural");
    expect(result.declarations).toContainEqual(local("countPlural", "count", "plural"));
    expect(result.messages["sv"]).toEqual({
      selectors: ["countPlural"],
      variants: [
        { match: { countPlural: "one" }, text: "{count} varor" },
        { match: { countPlural: "*" }, text: "{count} varor" },
      ],
    });
    const ordinal = makePlural(bundle, "count", true);
    expect(ordinal.messages["en"]!.variants.map((v) => v.match["countOrdinal"])).toEqual(["one", "two", "few", "*"]);
  });

  test("addExact goes on an alias of the input, before the plural", () => {
    const plural = makePlural(bundle, "count", false);
    const result = addExact(plural, "count", "0", ["sv"]);
    expect(result.selector).toBe("countExact");
    expect(result.declarations).toContainEqual(local("countExact", "count"));
    expect(result.messages["sv"]!.selectors).toEqual(["countExact", "countPlural"]);
    expect(result.messages["sv"]!.variants[0]).toEqual({ match: { countExact: "0", countPlural: "*" }, text: "{count} varor" });
  });

  test("makeSelect", () => {
    const result = makeSelect({ declarations: [], messages: { sv: { selectors: [], variants: [{ match: {}, text: "Pris" }] } } }, "unit", ["kg", "l"]);
    expect(result.messages["sv"]!.variants.map((v) => v.match)).toEqual([{ unit: "kg" }, { unit: "l" }, { unit: "*" }]);
    expect(result.declarations).toEqual([input("unit")]);
  });

  test("removeSelector keeps what matched anything on it", () => {
    expect(removeSelector(cart, "countExact")).toEqual({
      selectors: ["countPlural"],
      variants: [
        { match: { countPlural: "one" }, text: "Du har en vara i varukorgen." },
        { match: { countPlural: "*" }, text: "Du har {count} varor i varukorgen." },
      ],
    });
  });

  test("a translation's skeleton uses the target language's categories", () => {
    const rank: MessageDraft = { selectors: ["placeOrdinal"], variants: [{ match: { placeOrdinal: "one" }, text: "a" }, { match: { placeOrdinal: "*" }, text: "e" }] };
    expect(skeletonFor(rank, rankDeclarations, "en").variants.map((v) => v.match["placeOrdinal"])).toEqual(["one", "two", "few", "*"]);
    expect(skeletonFor(cart, cartDeclarations, "en").variants.map((v) => v.text)).toEqual(["", "", ""]);
  });

  test("settleDeclarations drops unused variables and declares new inputs", () => {
    const plain: MessageDraft = { selectors: [], variants: [{ match: {}, text: "{count} {unit}" }] };
    expect(settleDeclarations(cartDeclarations, [plain])).toEqual([input("count"), input("unit")]);
    expect(settleDeclarations(cartDeclarations, [cart])).toEqual(cartDeclarations);
    // Left behind by trying names out: no text reads them, and Paraglide would make them required arguments.
    const tried = [input("count"), input("plac77e"), input("place"), ...cartDeclarations.slice(1)];
    expect(settleDeclarations(tried, [cart, { selectors: [], variants: [{ match: {}, text: "{place}" }] }])).toEqual([
      input("count"),
      input("place"),
      ...cartDeclarations.slice(1),
    ]);
    expect(settleDeclarations([input("gone")], [{ selectors: [], variants: [{ match: {}, text: "x" }] }])).toEqual([]);
  });
});

describe("problems", () => {
  test("plural forms a language has but the message lacks", () => {
    const rank = { text: "", selectors: ["placeOrdinal"], variants: [{ match: { placeOrdinal: "one" }, text: "a" }, { match: { placeOrdinal: "*" }, text: "e" }] };
    expect(messageProblems(rank, rankDeclarations, "sv")).toEqual([]);
    expect(messageProblems(rank, rankDeclarations, "en")).toEqual([{ code: "plural_gap", selector: "placeOrdinal", categories: ["two", "few"] }]);
  });

  test("no fallback, numbers on a plural, unknown formatters", () => {
    expect(messageProblems({ text: "", selectors: ["unit"], variants: [{ match: { unit: "kg" }, text: "x" }] }, [input("unit")], "sv")).toEqual([{ code: "no_fallback" }]);
    expect(
      messageProblems({ text: "", selectors: ["countPlural"], variants: [{ match: { countPlural: "0" }, text: "x" }, { match: { countPlural: "*" }, text: "y" }] }, cartDeclarations, "sv"),
    ).toContainEqual({ code: "number_on_plural", selector: "countPlural", value: "0" });
    expect(messageProblems({ text: "{n: money}" }, [], "sv")).toEqual([{ code: "unknown_function", name: "money" }]);
    expect(messageProblems({ text: "{n: relativetime}" }, [], "sv")).toEqual([{ code: "relativetime_unit" }]);
  });
});
