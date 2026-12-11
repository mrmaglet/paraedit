import { describe, expect, test } from "bun:test";
import { parseJson, positionOf } from "../src/shared/json.ts";
import { checkProject, parseDeclaration, type CheckIssue } from "../src/shared/check.ts";

describe("parseJson", () => {
  const reason = (text: string) => {
    const result = parseJson(text);
    return result.ok ? "ok" : result.error.reason;
  };
  const line = (text: string) => {
    const result = parseJson(text);
    return result.ok ? undefined : positionOf(text, result.error.at);
  };

  test("accepts what JSON.parse accepts", () => {
    for (const text of ['{"a":"b"}', "[]", ' {"a":[1,-2.5e3,true,false,null,{}]} ', '"\\u00e5\\n"', "0"]) {
      const result = parseJson(text);
      expect(result.ok).toBe(true);
      expect(() => JSON.parse(text)).not.toThrow();
    }
  });

  test("says why a file is not JSON", () => {
    expect(reason('{"a": "b",}')).toBe("trailing_comma");
    expect(reason('["a",]')).toBe("trailing_comma");
    expect(reason('{"a": "b" "c": "d"}')).toBe("missing_comma");
    expect(reason('{"a" "b"}')).toBe("missing_colon");
    expect(reason("{'a': 'b'}")).toBe("single_quotes");
    expect(reason("{a: 1}")).toBe("unquoted_key");
    expect(reason('{"a": 1 // note\n}')).toBe("comment");
    expect(reason('{"a": "b}')).toBe("unterminated_string");
    expect(reason('{"a": "b\nc"}')).toBe("unterminated_string");
    expect(reason('{"a": "\\x"}')).toBe("invalid_escape");
    expect(reason('{"a": 01}')).toBe("invalid_number");
    expect(reason('{"a": 1}}')).toBe("extra_content");
    expect(reason('{"a": ')).toBe("unexpected_end");
    expect(reason("﻿{}")).toBe("bom");
    expect(reason("  ")).toBe("empty");
  });

  test("points at the line and column of the error", () => {
    expect(line('{\n  "a": "b",\n  "c": "d",\n}')).toMatchObject({ line: 3, column: 11 });
    expect(line('{\n  "a": "b"\n  "c": "d"\n}')).toMatchObject({ line: 3, column: 3 });
  });

  test("keeps where each property is", () => {
    const result = parseJson('{\n  "a": {\n    "b": "x"\n  }\n}');
    if (!result.ok || result.value.type !== "object") throw new Error("expected an object");
    const a = result.value.properties[0]!;
    expect(positionOf('{\n  "a": {\n    "b": "x"\n  }\n}', a.keyAt)).toMatchObject({ line: 2, column: 3 });
  });
});

describe("parseDeclaration", () => {
  test("reads inputs and locals as the plugin does", () => {
    expect(parseDeclaration("input count")).toEqual({ type: "input-variable", name: "count" });
    expect(parseDeclaration("local countPlural = count: plural type=ordinal")).toMatchObject({
      type: "local-variable",
      name: "countPlural",
      value: { arg: { name: "count" }, annotation: { name: "plural", options: [{ name: "type", value: { value: "ordinal" } }] } },
    });
    expect(parseDeclaration("local countExact = count")).toMatchObject({ value: { arg: { name: "count" } } });
  });

  test("refuses what the plugin can't read", () => {
    for (const text of ["inputs count", "input", "input två ord", "local = count", "local x count", "var x"]) expect(parseDeclaration(text)).toBeUndefined();
  });
});

describe("checkProject", () => {
  const run = (files: Record<string, string | null>, baseLocale = "en") =>
    checkProject({
      baseLocale,
      locales: Object.keys(files),
      files: Object.entries(files).map(([locale, content]) => ({ file: `messages/${locale}.json`, locale, pattern: "./messages/{locale}.json", content })),
    });
  const codes = (issues: CheckIssue[]) => issues.map((i) => `${i.locale}:${i.key ?? ""}:${i.code}`);

  test("a clean project has nothing to report", () => {
    const en = JSON.stringify({ $schema: "x", hi: "Hi {name}", a: { b: "B" } });
    const sv = JSON.stringify({ $schema: "x", hi: "Hej {name}", a: { b: "Bé" } });
    expect(run({ en, sv }).issues).toEqual([]);
  });

  test("reports broken JSON with its place and line", () => {
    const report = run({ en: '{\n  "a": "A",\n  "b": "B",\n}\n', sv: '{"a": "A2", "b": "B2"}' });
    const [error] = report.issues.filter((i) => i.code === "json_syntax");
    expect(error).toMatchObject({ severity: "error", file: "messages/en.json", line: 3, column: 11, params: { reason: "trailing_comma" }, source: '  "b": "B",' });
    expect(report.files.find((f) => f.locale === "en")).toMatchObject({ exists: true, valid: false, keys: 0 });
  });

  test("finds broken placeholders, with their column in the file", () => {
    const en = '{\n  "a": "Hi {two words}",\n  "b": "Open { brace",\n  "c": "Empty {}",\n  "d": "i18next {{name}}",\n  "e": "{count, plural, one {# item} other {# items}}",\n  "f": "\\"quoted\\" {x"\n}';
    const issues = run({ en }).issues;
    expect(codes(issues)).toEqual(["en:a:invalid_variable", "en:b:unclosed", "en:c:empty_placeholder", "en:d:double_braces", "en:e:icu_syntax", "en:f:unclosed"]);
    expect(issues[0]).toMatchObject({ line: 2, column: 12, excerpt: "{two words}" });
    // After two escaped quotes the column still points at the brace.
    expect(issues[5]).toMatchObject({ line: 7, column: 20 });
  });

  test("finds unbalanced markup and broken encoding", () => {
    const en = JSON.stringify({ b: "Read {#link}the terms", c: "Close{/b}", d: "FÃ¶rnamn" });
    expect(codes(run({ en }).issues)).toEqual(["en:b:unbalanced_markup", "en:c:unbalanced_markup", "en:d:encoding"]);
  });

  test("finds values that aren't messages and keys written twice", () => {
    const en = '{"a": 1, "b": null, "c": {}, "d": "x", "d": "y", "e.f": "1", "e": {"f": "2"}, "g": ["one", "two"]}';
    expect(codes(run({ en }).issues)).toEqual([
      "en:a:invalid_value",
      "en:b:invalid_value",
      "en:c:invalid_value",
      "en:d:duplicate_key",
      "en:e.f:duplicate_key",
      "en:g:array_value",
    ]);
  });

  test("finds leftover inputs and locals, and broken declarations and matches", () => {
    const message = (declarations: string[], match: Record<string, string>, selectors = ["countPlural"]) => [{ declarations, selectors, match }];
    const en = JSON.stringify({
      unused: message(["input count", "input old", "local countPlural = count: plural", "local stale = count"], { "countPlural=one": "One", "countPlural=*": "{count}" }),
      broken: message(["input count", "local = nope"], { "countPlural=*": "x" }),
      matches: message(["input count", "local countPlural = count: plural"], { "countPlural=one": "One", "countPlural": "x", "other=*": "{count}" }),
      none: [{ declarations: ["input n"], selectors: ["n"], match: {} }],
    });
    expect(codes(run({ en }).issues)).toEqual([
      "en:unused:unused_input",
      "en:unused:unused_local",
      "en:broken:invalid_declaration",
      "en:matches:invalid_match",
      "en:matches:match_not_selector",
      "en:none:no_variants",
    ]);
  });

  test("a variable is unused only when no language uses it, and is reported once", () => {
    const plural = (declarations: string[], other: string) => [{ declarations, selectors: ["countPlural"], match: { "countPlural=one": "One", "countPlural=*": other } }];
    const en = JSON.stringify({
      a: plural(["input count", "input name", "local countPlural = count: plural"], "{count} for {name}"),
      b: plural(["input count", "input old", "local countPlural = count: plural"], "{count}"),
    });
    const sv = JSON.stringify({
      // name is used in English only; countor is declared in Swedish only.
      a: plural(["input count", "input name", "input countor", "local countPlural = count: plural"], "{count}"),
      b: plural(["input count", "input old", "local countPlural = count: plural"], "{count}"),
    });
    const issues = run({ en, sv }).issues;
    expect(codes(issues)).toEqual(["en:b:unused_input", "sv:a:unused_input"]);
    expect(issues.map((i) => i.params?.["name"])).toEqual(["old", "countor"]);
  });

  test("nothing is called unused while a file can't be read", () => {
    const en = JSON.stringify({ b: [{ declarations: ["input old", "input n"], selectors: ["n"], match: { "n=*": "x" } }] });
    expect(codes(run({ en, sv: '{"b": ' }).issues)).toEqual(["sv::json_syntax"]);
  });

  test("leaves to the editor what it shows on each message", () => {
    // Missing and empty texts, variables unlike the base language, untranslated texts and Paraglide's warnings.
    const en = JSON.stringify({
      hi: "Hi {name}",
      only: "Only in en",
      same: "Settings",
      n: [{ declarations: ["input count", "local countPlural = count: plural"], selectors: ["countPlural"], match: { "countPlural=one": "One", "countPlural=0": "None" } }],
      t: "{d: relativetime}",
      f: "{x: money}",
    });
    const sv = JSON.stringify({ hi: "Hej {namn}", extra: "Bara på svenska", same: "Settings", empty: " ", todo: "TODO" });
    expect(run({ en, sv }).issues).toEqual([]);
  });

  test("reports a broken settings file and lists a missing file without an issue", () => {
    const report = checkProject({
      baseLocale: "en",
      locales: ["en", "sv"],
      files: [
        { file: "m/en.json", locale: "en", pattern: "p", content: "{}" },
        { file: "m/sv.json", locale: "sv", pattern: "p", content: null },
      ],
      settings: { file: "project.inlang/settings.json", content: '{"baseLocale": "en",}' },
      loadErrors: ["plugin failed"],
    });
    expect(report.issues.map((i) => i.code).sort()).toEqual(["load_error", "settings_syntax"]);
    expect(report.files.find((f) => f.locale === "sv")).toMatchObject({ exists: false, valid: false, keys: 0 });
  });
});
