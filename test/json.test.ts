import { describe, expect, test } from "bun:test";
import { findMessage } from "../src/shared/json.ts";

describe("findMessage", () => {
  test("keeps the file's formatting and drops the outer indent", () => {
    const json = '{\n  "a": {\n    "b": [\n      { "match": { "n=*": "x" } }\n    ],\n    "c": "d"\n  }\n}\n';
    expect(findMessage(json, "a.b")).toEqual({ text: '"b": [\n  { "match": { "n=*": "x" } }\n]', line: 3 });
    expect(findMessage(json, "a.c")).toEqual({ text: '"c": "d"', line: 6 });
  });

  test("finds dotted names, beside a text and inside a folder", () => {
    const json = '{"a":"text","a.b":"dotted","x":{"y.z":"mixed"}}';
    expect(findMessage(json, "a")?.text).toBe('"a":"text"');
    expect(findMessage(json, "a.b")?.text).toBe('"a.b":"dotted"');
    expect(findMessage(json, "x.y.z")?.text).toBe('"y.z":"mixed"');
  });

  test("is not fooled by quotes, braces and backslashes in texts", () => {
    const json = String.raw`{ "t": "a \"}, \\", "e": {}, "l": [], "å": "\\{x\\}" }`;
    expect(findMessage(json, "å")?.text).toBe(String.raw`"å": "\\{x\\}"`);
  });

  test("folders, missing keys, message structure and broken JSON give nothing", () => {
    const json = '{"a":{"b":[{"match":{"c":"d"}}]}}';
    for (const key of ["a", "a.c", "a.b.match", "match"]) expect(findMessage(json, key)).toBeUndefined();
    expect(findMessage('{"a":', "a")).toBeUndefined();
    expect(findMessage("", "a")).toBeUndefined();
  });
});
