import { describe, expect, test } from "bun:test";
import {
  isSimplePattern,
  patternToText,
  patternVariables,
  textToPattern,
  TextSyntaxError,
} from "../src/shared/text.ts";

const v = (name: string) => ({ type: "expression", arg: { type: "variable-reference", name } }) as const;
const t = (value: string) => ({ type: "text", value }) as const;

describe("textToPattern", () => {
  test("plain text", () => {
    expect(textToPattern("Hej världen")).toEqual([t("Hej världen")]);
  });

  test("empty text is an empty pattern", () => {
    expect(textToPattern("")).toEqual([]);
  });

  test("variables", () => {
    expect(textToPattern("Ta bort {name} från {team}!")).toEqual([t("Ta bort "), v("name"), t(" från "), v("team"), t("!")]);
  });

  test("variable with surrounding spaces", () => {
    expect(textToPattern("{ name }")).toEqual([v("name")]);
  });

  test("escaped braces and backslash", () => {
    expect(textToPattern("a \\{b\\} c \\\\ d")).toEqual([t("a {b} c \\ d")]);
  });

  test("lone backslash is kept", () => {
    expect(textToPattern("C:\\temp")).toEqual([t("C:\\temp")]);
  });

  test("errors carry a code for the UI to translate", () => {
    const code = (text: string) => {
      try {
        textToPattern(text);
      } catch (e) {
        return [(e as TextSyntaxError).code, (e as TextSyntaxError).text];
      }
    };
    expect(code("a {")).toEqual(["unclosed", undefined]);
    expect(code("a }")).toEqual(["unopened", undefined]);
    expect(code("a {två ord} b")).toEqual(["invalid_variable", "{två ord}"]);
  });

  test("errors", () => {
    expect(() => textToPattern("Hej {")).toThrow(TextSyntaxError);
    expect(() => textToPattern("Hej }")).toThrow(TextSyntaxError);
    expect(() => textToPattern("{}")).toThrow(TextSyntaxError);
    expect(() => textToPattern("{två ord}")).toThrow(TextSyntaxError);
    expect(() => textToPattern("{count: }")).toThrow(TextSyntaxError);
    expect(() => textToPattern("{n: number style}")).toThrow(TextSyntaxError);
    expect(() => textToPattern("{#}")).toThrow(TextSyntaxError);
  });
});

describe("patternToText", () => {
  test("round trips", () => {
    for (const text of ["", "Hej {name}", "a \\{b\\} c \\\\ d", "{a}{b}", "Rad 1\nRad 2"]) {
      expect(patternToText(textToPattern(text))).toBe(text);
    }
  });

  test("renders non-simple expressions for display", () => {
    const pattern = [
      { type: "expression", arg: { type: "variable-reference", name: "n" }, annotation: { type: "function-reference", name: "number", options: [] } },
    ];
    expect(patternToText(pattern)).toBe("{n: number}");
    expect(isSimplePattern(pattern)).toBe(false);
  });

  test("markup is not simple", () => {
    expect(isSimplePattern([{ type: "markup-start", name: "b" }, t("x"), { type: "markup-end", name: "b" }])).toBe(false);
  });
});

test("patternVariables dedupes in order", () => {
  expect(patternVariables(textToPattern("{b} {a} {b}"))).toEqual(["b", "a"]);
});
