/**
 * A key's input variables, with the type their use implies, so the record can
 * offer a fitting test value: a stepper for counts, a list for select values,
 * a date picker for dates.
 */
import { useCallback, useEffect, useState } from "react";
import type { Entry } from "../shared/types.ts";
import { RELATIVE_TIME_UNITS, selectorInfo } from "../shared/message.ts";
import { tokenize } from "../shared/text.ts";
import { kindOf, sampleValue } from "./formatting.ts";

export type VariableType =
  | { kind: "number"; plural: boolean }
  | { kind: "date" }
  | { kind: "choice"; values: string[] }
  | { kind: "text" };

export type VariableInfo = { name: string; type: VariableType; sample: unknown };

const FRIENDLY: [RegExp, string][] = [
  [/^(first)?name$|user|person|author/i, "Kim"],
  [/mail/i, "kim@example.com"],
  [/product|item/i, "Havregryn 1,5 kg"],
  [/city|place_?name/i, "Malmö"],
  [/language/i, "English"],
];

/**
 * The key's input variables that the languages use now, in the order they first
 * appear, with their types. A variable only declared, and no longer read by any
 * text or selector, is left out: it has nothing to preview.
 */
export function keyVariables(entry: Entry, baseLocale: string): VariableInfo[] {
  const order: string[] = [];
  const add = (n: string) => !order.includes(n) && order.push(n);
  const cells = [entry.cells[baseLocale], ...Object.entries(entry.cells).filter(([l]) => l !== baseLocale).map(([, c]) => c)];
  for (const cell of cells) cell?.variables.forEach(add);

  const numbers = new Set<string>();
  const plurals = new Set<string>();
  const dates = new Set<string>();
  const choices = new Map<string, Set<string>>();
  const samples = new Map<string, unknown>();
  const choose = (name: string, value: string) => (choices.get(name) ?? choices.set(name, new Set()).get(name)!).add(value);

  for (const cell of cells) {
    if (!cell) continue;
    for (const s of cell.selectors ?? []) {
      const info = selectorInfo(s, entry.declarations);
      if (!info.input) continue;
      if (info.kind === "plural" || info.kind === "ordinal") {
        numbers.add(info.input);
        plurals.add(info.input);
      } else if (info.kind === "value") {
        for (const v of cell.variants ?? []) {
          const value = v.match[s];
          if (!value || value === "*") continue;
          if (Number.isFinite(Number(value))) numbers.add(info.input);
          else choose(info.input, value);
        }
      }
    }
    for (const text of cell.variants ? cell.variants.map((v) => v.text) : [cell.text]) {
      for (const t of tokenize(text)) {
        if (t.kind !== "expression" || t.node.arg.type !== "variable-reference") continue;
        const name = t.node.arg.name;
        const a = t.node.annotation;
        if (!a) continue;
        const kind = kindOf(a);
        if (kind === "date" || kind === "time" || kind === "datetime") dates.add(name);
        else if (kind !== "custom" || a.name === "number") numbers.add(name);
        if (!samples.has(name)) samples.set(name, sampleValue(kind));
        // {d: relativetime unit=$unit}: unit is one of Intl's units.
        for (const o of a.options) {
          if (a.name !== "relativetime" || o.name !== "unit" || o.value.type !== "variable-reference") continue;
          const unit = o.value.name;
          RELATIVE_TIME_UNITS.forEach((u) => choose(unit, u));
        }
      }
    }
  }
  for (const d of entry.declarations) {
    if (d.type !== "local-variable" || d.value.arg.type !== "variable-reference" || !d.value.annotation) continue;
    const kind = kindOf(d.value.annotation);
    if (kind === "date" || kind === "time" || kind === "datetime") dates.add(d.value.arg.name);
    else if (d.value.annotation.name !== "plural") numbers.add(d.value.arg.name);
  }

  return order.map((name) => {
    const values = choices.get(name);
    let type: VariableType;
    if (dates.has(name)) type = { kind: "date" };
    else if (values && !numbers.has(name)) type = { kind: "choice", values: [...values] };
    else if (numbers.has(name)) type = { kind: "number", plural: plurals.has(name) };
    else type = { kind: "text" };
    let sample: unknown;
    if (type.kind === "number") sample = plurals.has(name) ? 1 : (samples.get(name) ?? 3);
    else if (type.kind === "date") sample = new Date().toISOString();
    else if (type.kind === "choice") sample = type.values[0];
    else sample = FRIENDLY.find(([re]) => re.test(name))?.[1] ?? name;
    return { name, type, sample };
  });
}

/** Test values for a key's variables, kept per key in this browser. */
export function useTestValues(key: string, variables: VariableInfo[]): [Record<string, unknown>, (name: string, value: unknown) => void] {
  const storageKey = `paraglide-editor.test.${key}`;
  const read = useCallback((): Record<string, unknown> => {
    let stored: Record<string, unknown> = {};
    try {
      stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, unknown>;
    } catch {
      // ignored: start over
    }
    return Object.fromEntries(variables.map((v) => [v.name, v.name in stored ? stored[v.name] : v.sample]));
  }, [storageKey, variables]);
  const [values, setValues] = useState(read);
  const signature = variables.map((v) => `${v.name}:${v.type.kind}`).join(",");
  // Another key, or other variables: read again.
  useEffect(() => setValues(read()), [storageKey, signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback(
    (name: string, value: unknown) => {
      setValues((current) => {
        const next = { ...current, [name]: value };
        localStorage.setItem(storageKey, JSON.stringify(next));
        return next;
      });
    },
    [storageKey],
  );
  return [values, set];
}

/** `m["demo.cart_count"]({ count: 3 })`, as the app calls the message. */
export function codeSnippet(key: string, values: Record<string, unknown>, variables: VariableInfo[]): string {
  const access = /^[A-Za-z_$][\w$]*$/.test(key) ? `m.${key}` : `m[${JSON.stringify(key)}]`;
  if (variables.length === 0) return `${access}()`;
  const args = variables.map((v) => {
    const value = values[v.name];
    const prop = /^[A-Za-z_$][\w$]*$/.test(v.name) ? v.name : JSON.stringify(v.name);
    if (v.type.kind === "date") return `${prop}: new Date(${JSON.stringify(value)})`;
    return `${prop}: ${typeof value === "number" ? String(value) : JSON.stringify(value ?? "")}`;
  });
  return `${access}({ ${args.join(", ")} })`;
}
