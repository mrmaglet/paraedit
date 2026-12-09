import { describe, expect, test } from "bun:test";
import { buildTree, compareKeys, entryIssues, inScope, matchesQuery } from "../src/shared/filter.ts";
import type { Entry } from "../src/shared/types.ts";

const cell = (text: string, variables: string[] = []) => ({ text, editable: true, variables });

const entries: Entry[] = [
  { key: "exempel.admin.users.title", cells: { sv: cell("Användare"), en: cell("Users") } },
  { key: "exempel.admin.users.invite", cells: { sv: cell("Bjud in {email}", ["email"]), en: cell("Invite {mail}", ["mail"]) } },
  { key: "exempel.administration.x", cells: { sv: cell("Admin") } },
  { key: "exempel.shop.checkout", cells: { sv: cell("Till kassan"), en: cell("") } },
  { key: "other.exempel.admin", cells: { sv: cell("Annat") } },
];

const find = (query: string) => entries.filter((e) => matchesQuery(e, query, ["sv", "en"])).map((e) => e.key);

describe("matchesQuery", () => {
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

test("entryIssues", () => {
  const issues = (key: string) => entryIssues(entries.find((e) => e.key === key)!, ["sv", "en", "de"], "sv");
  expect(issues("exempel.admin.users.invite")).toEqual({
    missing: ["de"],
    empty: [],
    mismatch: [{ locale: "en", absent: ["email"], extra: ["mail"] }],
  });
  expect(issues("exempel.shop.checkout")).toEqual({ missing: ["de"], empty: ["en"], mismatch: [] });
});

test("compareKeys keeps a namespace's own keys together, before sub-namespaces", () => {
  const keys = ["a.b.c", "a_b", "a.z", "b", "a.a", "a.b.a"];
  expect(keys.sort(compareKeys)).toEqual(["a_b", "b", "a.a", "a.z", "a.b.a", "a.b.c"]);
});

test("buildTree counts keys and missing per namespace", () => {
  const tree = buildTree([
    { key: "a.b.c", missing: true },
    { key: "a.b.d", missing: false },
    { key: "a.e", missing: false },
    { key: "flat", missing: true },
  ]);
  expect(tree.count).toBe(4);
  expect(tree.missing).toBe(2);
  expect(tree.children.map((c) => c.path)).toEqual(["a"]);
  const a = tree.children[0]!;
  expect([a.count, a.missing]).toEqual([3, 1]);
  expect(a.children.map((c) => [c.path, c.count, c.missing])).toEqual([["a.b", 2, 1]]);
});
