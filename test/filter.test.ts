import { describe, expect, test } from "bun:test";
import { buildTree, compareKeys, compileQuery, entryIssues, filterTree, groupByParent, inScope, matchesQuery, parseQuery, sortEntries } from "../src/shared/filter.ts";
import type { Entry } from "../src/shared/types.ts";

const cell = (text: string, variables: string[] = []) => ({ text, editable: true, variables });

const entries: Entry[] = [
  { key: "exempel.admin.users.title", cells: { sv: cell("Användare"), en: cell("Users") }, declarations: [] },
  { key: "exempel.admin.users.invite", cells: { sv: cell("Bjud in {email}", ["email"]), en: cell("Invite {mail}", ["mail"]) }, declarations: [] },
  { key: "exempel.administration.x", cells: { sv: cell("Admin") }, declarations: [] },
  { key: "exempel.shop.checkout", cells: { sv: cell("Till kassan"), en: cell("") }, declarations: [] },
  { key: "other.exempel.admin", cells: { sv: cell("Annat") }, declarations: [] },
];

const find = (query: string) => entries.filter((e) => matchesQuery(e, query, ["sv", "en"])).map((e) => e.key);

describe("matchesQuery", () => {
  test("locale prefix searches one language, shown or not", () => {
    expect(entries.filter((e) => matchesQuery(e, "en:users", ["sv"], ["sv", "en"])).map((e) => e.key)).toEqual([
      "exempel.admin.users.title",
    ]);
    expect(find("sv:admin")).toEqual(["exempel.administration.x"]);
  });

  test("! finds missing or empty texts", () => {
    expect(find("en:!")).toEqual(["exempel.administration.x", "exempel.shop.checkout", "other.exempel.admin"]);
    expect(find("!")).toEqual(["exempel.administration.x", "exempel.shop.checkout", "other.exempel.admin"]);
    expect(find("-en:!")).toEqual(["exempel.admin.users.title", "exempel.admin.users.invite"]);
  });

  test("key: prefix, negation and quoted phrases", () => {
    expect(find("key:users -invite")).toEqual(["exempel.admin.users.title"]);
    expect(find('"till kassan"')).toEqual(["exempel.shop.checkout"]);
    expect(find('sv:"bjud in"')).toEqual(["exempel.admin.users.invite"]);
  });

  test("an unfinished or unknown prefix does not filter by language", () => {
    expect(find("sv:")).toHaveLength(entries.length);
    expect(parseQuery("http://x", ["sv"])).toEqual([{ kind: "text", value: "http://x", negate: false }]);
    expect(parseQuery("-", ["sv"])).toEqual([{ kind: "text", value: "-", negate: false }]);
  });

  test("dotted term matches whole segments from their start", () => {
    expect(find("exempel.admin")).toEqual([
      "exempel.admin.users.title",
      "exempel.admin.users.invite",
      "exempel.administration.x",
      "other.exempel.admin",
    ]);
  });

  test("trailing dot restricts to the namespace", () => {
    expect(find("exempel.admin.")).toEqual(["exempel.admin.users.title", "exempel.admin.users.invite"]);
  });

  test("dotted term does not match inside a segment", () => {
    expect(find("mpel.admin")).toEqual([]);
  });

  test("plain terms match key or text, case-insensitive, all terms required", () => {
    expect(find("KASSAN")).toEqual(["exempel.shop.checkout"]);
    expect(find("users bjud")).toEqual(["exempel.admin.users.invite"]);
    expect(find("users nope")).toEqual([]);
  });

  test("only searches the given locales", () => {
    expect(entries.filter((e) => matchesQuery(e, "invite", ["sv"])).map((e) => e.key)).toEqual([
      "exempel.admin.users.invite", // via key
    ]);
    expect(entries.filter((e) => matchesQuery(e, "users", ["sv"])).length).toBe(2); // via key
    expect(entries.filter((e) => matchesQuery(e, "Users", ["en"])).length).toBe(2);
  });
});

test("inScope is recursive and segment-aware", () => {
  expect(inScope("exempel.admin.users.title", "exempel.admin")).toBe(true);
  expect(inScope("exempel.admin", "exempel.admin")).toBe(true);
  expect(inScope("exempel.administration.x", "exempel.admin")).toBe(false);
  expect(inScope("anything", "")).toBe(true);
});

test("inScope without recursion takes only the keys directly in the namespace", () => {
  expect(inScope("exempel.admin.title", "exempel.admin", false)).toBe(true);
  expect(inScope("exempel.admin.users.title", "exempel.admin", false)).toBe(false);
  expect(inScope("exempel.admin", "exempel.admin", false)).toBe(false);
  expect(inScope("exempel.administration.x", "exempel.admin", false)).toBe(false);
  expect(inScope("a.b.c", "", false)).toBe(true);
});

test("buildTree counts the keys directly in a namespace apart from those below it", () => {
  const tree = buildTree(["top", "a.x", "a.b.y", "a.b.z"].map((key) => ({ key, missing: [], empty: [] })));
  const a = tree.children[0]!;
  expect([tree.count, tree.direct]).toEqual([4, 1]);
  expect([a.count, a.direct]).toEqual([3, 1]);
  expect([a.children[0]!.count, a.children[0]!.direct]).toEqual([2, 2]);
});

test("entryIssues", () => {
  const issues = (key: string) => entryIssues(entries.find((e) => e.key === key)!, ["sv", "en", "de"], "sv");
  expect(issues("exempel.admin.users.invite")).toEqual({
    missing: ["de"],
    empty: [],
    mismatch: [{ locale: "en", absent: ["email"], extra: ["mail"] }],
    problems: [],
  });
  expect(issues("exempel.shop.checkout")).toEqual({ missing: ["de"], empty: ["en"], mismatch: [], problems: [] });
});

test("compareKeys keeps a namespace's own keys together, before sub-namespaces", () => {
  const keys = ["a.b.c", "a_b", "a.z", "b", "a.a", "a.b.a"];
  expect(keys.sort(compareKeys)).toEqual(["a_b", "b", "a.a", "a.z", "a.b.a", "a.b.c"]);
});

test("buildTree counts keys and missing per namespace and locale", () => {
  const tree = buildTree([
    { key: "a.b.c", missing: ["en"], empty: [] },
    { key: "a.b.d", missing: [], empty: [] },
    { key: "a.e", missing: [], empty: [] },
    { key: "flat", missing: ["en", "fi"], empty: [] },
    { key: "a.b.f", missing: [], empty: ["fi"] },
  ]);
  expect(tree.count).toBe(5);
  expect(tree.missing).toBe(3);
  expect(tree.gaps).toEqual({ en: { missing: 2, empty: 0 }, fi: { missing: 1, empty: 1 } });
  expect(tree.children.map((c) => c.path)).toEqual(["a"]);
  const a = tree.children[0]!;
  expect([a.count, a.missing]).toEqual([4, 2]);
  expect(a.gaps).toEqual({ en: { missing: 1, empty: 0 }, fi: { missing: 0, empty: 1 } });
  expect(a.children.map((c) => [c.path, c.count, c.missing])).toEqual([["a.b", 3, 2]]);
});

test("buildTree counts variable mismatches per namespace and locale", () => {
  const tree = buildTree([
    { key: "a.b.c", missing: [], empty: [], mismatch: ["en", "fi"] },
    { key: "a.b.d", missing: [], empty: [], mismatch: ["fi"] },
    { key: "x.y", missing: [], empty: [] },
  ]);
  expect([tree.warnings, tree.mismatches]).toEqual([2, { en: 1, fi: 2 }]);
  const b = tree.children[0]!.children[0]!;
  expect([b.path, b.warnings]).toEqual(["a.b", 2]);
  expect(tree.children[1]!.warnings).toBe(0);
});

test("filterTree keeps matches with their subtree and opens their ancestors", () => {
  const tree = buildTree(
    ["shop.cart.title", "shop.checkout.pay", "admin.users.title", "admin.cart.x"].map((key) => ({ key, missing: [], empty: [] })),
  );
  const { tree: filtered, expand } = filterTree(tree, "CART");
  expect(filtered.children.map((c) => [c.path, c.children.map((g) => g.path)])).toEqual([
    ["admin", ["admin.cart"]],
    ["shop", ["shop.cart"]],
  ]);
  expect([...expand].sort()).toEqual(["admin", "shop"]);
  expect(filterTree(tree, "shop").tree.children[0]!.children.length).toBe(2);
  expect(filterTree(tree, "nothing").tree.children).toEqual([]);
});

test("sortEntries sorts by a locale's text, keeping empty ones last", () => {
  const items = entries.map((entry) => ({ entry }));
  const keys = (sort: Parameters<typeof sortEntries>[1]) => sortEntries(items, sort).map((i) => i.entry.key);
  expect(keys({ column: "locale:en", dir: "asc" })).toEqual([
    "exempel.admin.users.invite",
    "exempel.admin.users.title",
    "exempel.administration.x",
    "exempel.shop.checkout",
    "other.exempel.admin",
  ]);
  expect(keys({ column: "locale:en", dir: "desc" }).slice(0, 2)).toEqual(["exempel.admin.users.title", "exempel.admin.users.invite"]);
  expect(keys({ column: "locale:sv", dir: "asc" })[0]).toBe("exempel.administration.x");
  expect(keys({ column: "key", dir: "desc" })[0]).toBe("other.exempel.admin");
});

describe("groupByParent", () => {
  test("runs of the same parent namespace", () => {
    expect(groupByParent(entries.map((entry) => ({ entry }))).map((g) => [g.path, g.items.length])).toEqual([
      ["exempel.admin.users", 2],
      ["exempel.administration", 1],
      ["exempel.shop", 1],
      ["other.exempel", 1],
    ]);
  });
});

describe("column filters", () => {
  const inColumn = (query: string, column: string) =>
    entries.filter(compileQuery(query, ["sv", "en"], ["sv", "en"], column)).map((e) => e.key);

  test("plain words search only that column", () => {
    expect(inColumn("users", "key")).toEqual(["exempel.admin.users.title", "exempel.admin.users.invite"]);
    expect(inColumn("users", "en")).toEqual(["exempel.admin.users.title"]);
    expect(inColumn("users", "sv")).toEqual([]);
  });

  test("! and dotted words in a language column", () => {
    expect(inColumn("!", "en")).toEqual(["exempel.administration.x", "exempel.shop.checkout", "other.exempel.admin"]);
    expect(inColumn("-!", "en")).toEqual(["exempel.admin.users.title", "exempel.admin.users.invite"]);
    expect(inColumn("{email}", "sv")).toEqual(["exempel.admin.users.invite"]);
  });

  test("prefixed terms keep their meaning", () => {
    expect(inColumn("sv:kassan", "key")).toEqual(["exempel.shop.checkout"]);
  });
});
