import { describe, expect, test } from "bun:test";
import { checkKey, guessInput, indexKeys, keyFromText, nearestSource, normalizeKey, parsePaste, remember, renameInText, revary, shape, suggestFolders, toCreate, type Variation } from "../src/shared/create.ts";
import { plainDraft, type Bundle } from "../src/shared/message.ts";

const index = indexKeys(["flat", "shop.checkout", "shop.cart.count", "shop.cart.empty", "admin.users.title"]);

describe("key paths", () => {
  test("shows which levels exist and which are new", () => {
    const check = checkKey("shop.campaign.title", index);
    expect(check.error).toBeUndefined();
    expect(check.levels.map((l) => [l.name, l.exists])).toEqual([["shop", true], ["campaign", false], ["title", false]]);
  });

  test("refuses existing, empty and malformed keys", () => {
    const code = (key: string) => checkKey(key, index).error?.code;
    expect(code("")).toBe("empty");
    expect(code("shop.")).toBe("empty_level");
    expect(code(".shop")).toBe("empty_level");
    expect(code("a..b")).toBe("empty_level");
    expect(code("shop.checkout")).toBe("exists");
    expect(checkKey("shop.a{b", index).error).toEqual({ code: "invalid_level", level: "a{b" });
    expect(code("$schema")).toBe("invalid_level");
    expect(code("__proto__")).toBe("invalid_level");
    expect(code("åäö.new-key_2")).toBeUndefined();
  });

  test("a key below a text, and a text in a folder's place", () => {
    expect(checkKey("shop.checkout.button", index).underText).toBe("shop.checkout");
    expect(checkKey("shop.cart", index)).toMatchObject({ error: undefined, overFolder: 2 });
  });

  test("spaces become underscores", () => expect(normalizeKey(" new area.my title")).toBe("new_area.my_title"));

  test("a key from a text", () => {
    expect(keyFromText("Spara ändringar, {name}!")).toBe("spara_andringar");
    expect(keyFromText("One two three four five six")).toBe("one_two_three_four_five");
    expect(keyFromText("{count}")).toBe("");
  });

  test("suggests the next level first, then folders anywhere", () => {
    expect(suggestFolders("", index)).toEqual(["admin", "shop"]);
    expect(suggestFolders("shop.", index)).toEqual(["shop.cart"]);
    expect(suggestFolders("users", index)).toEqual(["admin.users"]);
    expect(suggestFolders("nothing", index)).toEqual([]);
  });

  test("a new key goes to its neighbours' files", () => {
    const entries = [{ key: "a.x", source: "one" }, { key: "a.b.x", source: "two" }, { key: "a.y", source: "one" }];
    expect(nearestSource("a.new", entries)).toBe("one");
    expect(nearestSource("a.b.new", entries)).toBe("two");
    expect(nearestSource("a.c.new", entries)).toBe("one");
    expect(nearestSource("new", entries)).toBeUndefined();
  });
});

describe("shape of a new message", () => {
  const plain = (texts: Record<string, string>): Bundle => ({ declarations: [], messages: Object.fromEntries(Object.entries(texts).map(([l, t]) => [l, plainDraft(t)])) });
  const texts = (b: Bundle, l: string) => b.messages[l]!.variants.map((v) => [b.messages[l]!.selectors.map((s) => v.match[s]).join(","), v.text]);
  const plural: Variation = { kind: "plural", input: "count", values: [], exact: [] };
  const setText = (b: Bundle, l: string, i: number, text: string): Bundle => ({
    ...b,
    messages: { ...b.messages, [l]: { ...b.messages[l]!, variants: b.messages[l]!.variants.map((v, j) => (i === j ? { ...v, text } : v)) } },
  });

  test("each language gets the plural forms it needs, starting from the text", () => {
    const b = shape(plain({ en: "{count} items", pl: "" }), plural);
    expect(texts(b, "en")).toEqual([["one", "{count} items"], ["*", "{count} items"]]);
    expect(texts(b, "pl").map(([m]) => m)).toEqual(["one", "few", "many", "*"]);
  });

  test("exact numbers start empty; texts survive adding and removing cases", () => {
    let b = setText(shape(plain({ en: "{count} items" }), plural), "en", 0, "One item");
    b = shape(b, { ...plural, exact: ["0"] });
    expect(texts(b, "en")).toEqual([["0,*", ""], ["*,one", "One item"], ["*,*", "{count} items"]]);
    b = setText(b, "en", 0, "Empty");
    const kept = remember(b);
    b = shape(b, plural, kept);
    expect(texts(b, "en")).toEqual([["one", "One item"], ["*", "{count} items"]]);
    expect(texts(shape(b, { ...plural, exact: ["0"] }, kept), "en")[0]).toEqual(["0,*", "Empty"]);
  });

  test("going to plain and back brings the cases' texts back", () => {
    const b = setText(shape(plain({ en: "{count} items" }), plural), "en", 0, "One item");
    const kept = remember(b);
    const flat = shape(b, { kind: "plain", input: "", values: [], exact: [] }, kept);
    expect(flat).toEqual(plain({ en: "{count} items" }));
    expect(texts(shape(flat, plural, kept), "en")).toEqual(texts(b, "en"));
  });

  test("another variable name is renamed in the texts, unless the texts already use it", () => {
    const b = shape(plain({ en: "{name} has {count: number} items" }), plural);
    const renamed = revary(b, plural, "total");
    expect(renamed.messages["en"]!.selectors).toEqual(["totalPlural"]);
    expect(renamed.messages["en"]!.variants[0]!.text).toBe("{name} has {total: number} items");
    expect(revary(b, plural, "name").messages["en"]!.variants[0]!.text).toBe("{name} has {count: number} items");
    expect(renameInText("{d: relativetime unit=$u} \\{u\\} {u}{#a x=$u}b{/a}", "u", "unit")).toBe("{d: relativetime unit=$unit} \\{u\\} {unit}{#a x=$unit}b{/a}");
  });

  test("the variable is guessed from the texts", () => {
    expect(guessInput("plural", [])).toBe("count");
    expect(guessInput("plural", ["name", "antal"])).toBe("antal");
    expect(guessInput("plural", ["varor"])).toBe("varor");
    expect(guessInput("select", ["name"])).toBe("type");
  });

  test("only languages with a text are written, with the variables they use", () => {
    const created = toCreate("a.b", shape(plain({ sv: "{count} varor", en: "" }), plural), "sv");
    expect(Object.keys(created.messages)).toEqual(["sv"]);
    expect(created.declarations!.map((d) => d.name)).toEqual(["count", "countPlural"]);
    // Without any text the key is created with an empty base text.
    expect(toCreate("a.b", plain({ sv: "", en: "" }), "sv")).toEqual({ key: "a.b", declarations: [], messages: { sv: plainDraft("") } });
  });
});

describe("pasting", () => {
  test("rows and columns from a spreadsheet", () => {
    expect(parsePaste("just text")).toBeUndefined();
    expect(parsePaste("a\tA\r\nb\tB\r\n")).toEqual([["a", "A"], ["b", "B"]]);
    expect(parsePaste("a\t\"two\nlines \"\"q\"\"\"\tc\n\nb\t")).toEqual([["a", 'two\nlines "q"', "c"], ["b", ""]]);
    expect(parsePaste("a\nb")).toEqual([["a"], ["b"]]);
  });
});
