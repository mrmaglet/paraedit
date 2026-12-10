import { describe, expect, test } from "bun:test";
import { shape, type Variation } from "../src/shared/create.ts";
import { declarationToText, makePlural, makeSelect, plainDraft, type Bundle } from "../src/shared/message.ts";
import { changeVariation, readVariation, renameVariable } from "../src/shared/revise.ts";
import type { Expression } from "../src/shared/text.ts";
import type { Declaration } from "../src/shared/types.ts";

const plain = (texts: Record<string, string>): Bundle => ({ declarations: [], messages: Object.fromEntries(Object.entries(texts).map(([l, t]) => [l, plainDraft(t)])) });
const cases = (b: Bundle, l: string) => Object.fromEntries(b.messages[l]!.variants.map((v) => [b.messages[l]!.selectors.map((s) => `${s}=${v.match[s]}`).join(","), v.text]));
const declared = (b: Bundle) => b.declarations.map(declarationToText);

const local = (name: string, of: string, plural: boolean): Declaration => {
  const value: Expression = { type: "expression", arg: { type: "variable-reference", name: of } };
  return { type: "local-variable", name, value: plural ? { ...value, annotation: { type: "function-reference", name: "plural", options: [] } } : value };
};

/** "Empty", "One item", "{count} items for {name}". */
const cart: Bundle = {
  declarations: [{ type: "input-variable", name: "count" }, { type: "input-variable", name: "name" }, local("countExact", "count", false), local("countPlural", "count", true)],
  messages: {
    en: {
      selectors: ["countExact", "countPlural"],
      variants: [
        { match: { countExact: "0", countPlural: "*" }, text: "Empty" },
        { match: { countExact: "*", countPlural: "one" }, text: "One item" },
        { match: { countExact: "*", countPlural: "*" }, text: "{count: number} items for {name}" },
      ],
    },
    ja: plainDraft("{count}"),
  },
};
const cartVariation: Variation = { kind: "plural", input: "count", values: [], exact: ["0"] };

describe("reading what a key varies on", () => {
  test("plain, count with exact numbers, value", () => {
    expect(readVariation(plain({ en: "Hi {name}" }))?.kind).toBe("plain");
    expect(readVariation(cart)).toEqual(cartVariation);
    expect(readVariation(makeSelect(plain({ en: "x" }), "unit", ["kg", "l"]))).toEqual({ kind: "select", input: "unit", values: ["kg", "l"], exact: [] });
  });

  test("more than one variable is not one variation", () => {
    expect(readVariation(makeSelect(makePlural(plain({ en: "x" }), "count", false), "unit", ["kg"]))).toBeUndefined();
  });
});

describe("changing it", () => {
  test("a new name is changed in texts, selectors and derived variables of every language", () => {
    const { bundle, lost } = changeVariation(cart, cartVariation, { ...cartVariation, input: "total" });
    expect(lost).toEqual([]);
    expect(declared(bundle)).toEqual(["input total", "input name", "local totalExact = total", "local totalPlural = total: plural"]);
    expect(cases(bundle, "en")).toEqual({
      "totalExact=0,totalPlural=*": "Empty",
      "totalExact=*,totalPlural=one": "One item",
      "totalExact=*,totalPlural=*": "{total: number} items for {name}",
    });
    expect(bundle.messages["ja"]).toEqual(plainDraft("{total}"));
  });

  test("a derived name that is taken gets another", () => {
    const b = renameVariable({ ...cart, declarations: [...cart.declarations, { type: "input-variable", name: "totalPlural" }] }, "count", "total");
    expect(b.messages["en"]!.selectors).toEqual(["totalExact", "totalPlural2"]);
  });

  test("varying on a variable the texts already show leaves the texts alone", () => {
    const { bundle } = changeVariation(cart, cartVariation, { ...cartVariation, input: "name" });
    expect(bundle.messages["en"]!.selectors).toEqual(["nameExact", "namePlural"]);
    expect(Object.values(cases(bundle, "en"))).toEqual(["Empty", "One item", "{count: number} items for {name}"]);
  });

  test("an exact number starts from the general text; removing the last one reports its text", () => {
    const more = changeVariation(cart, cartVariation, { ...cartVariation, exact: ["0", "5"] });
    expect(more.lost).toEqual([]);
    expect(cases(more.bundle, "en")["countExact=5,countPlural=*"]).toBe("{count: number} items for {name}");
    const less = changeVariation(cart, cartVariation, { ...cartVariation, exact: [] });
    expect(less.lost).toEqual([{ locale: "en", text: "Empty" }]);
    expect(cases(less.bundle, "en")).toEqual({ "countPlural=one": "One item", "countPlural=*": "{count: number} items for {name}" });
    expect(declared(less.bundle)).toEqual(["input count", "input name", "local countPlural = count: plural"]);
  });

  test("values come and go", () => {
    const from: Variation = { kind: "select", input: "unit", values: ["kg", "l"], exact: [] };
    const b = makeSelect(plain({ en: "Price" }), "unit", ["kg", "l"]);
    b.messages["en"]!.variants[0]!.text = "Per kilo";
    const { bundle, lost } = changeVariation(b, from, { ...from, values: ["l", "st"] });
    expect(lost).toEqual([{ locale: "en", text: "Per kilo" }]);
    expect(cases(bundle, "en")).toEqual({ "unit=l": "Price", "unit=st": "Price", "unit=*": "Price" });
  });

  test("to one text: the others are reported, and a variable no text shows is no longer passed in", () => {
    const { bundle, lost } = changeVariation(cart, cartVariation, { kind: "plain", input: "", values: [], exact: [] });
    expect(lost.map((l) => l.text)).toEqual(["Empty", "One item"]);
    expect(declared(bundle)).toEqual(["input count", "input name"]);
    const unit: Variation = { kind: "select", input: "unit", values: ["kg"], exact: [] };
    expect(changeVariation(makeSelect(plain({ en: "Price" }), "unit", ["kg"]), unit, { kind: "plain", input: "", values: [], exact: [] }).bundle.declarations).toEqual([]);
  });

  test("another kind keeps the cases they share, and derived variables the texts show", () => {
    const { bundle } = changeVariation(cart, cartVariation, { ...cartVariation, kind: "ordinal" });
    expect(cases(bundle, "en")["countExact=0,countOrdinal=*"]).toBe("Empty");
    const shown: Bundle = { declarations: [local("amount", "count", false)], messages: { en: plainDraft("{amount} items") } };
    expect(declared(shape(shown, { kind: "select", input: "unit", values: ["kg"], exact: [] }))).toContain("local amount = count");
  });
});
