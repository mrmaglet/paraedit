/**
 * The formatters Paraglide JS compiles, as the choices the UI offers:
 * "Price" is `number style=currency currency=SEK`, "Date" is
 * `datetime dateStyle=medium`, and so on. Switching kind keeps the options
 * that still apply.
 */
import type { Annotation, Option } from "../shared/text.ts";
import { m } from "./i18n.ts";

export type FormatKind = "none" | "number" | "percent" | "currency" | "unit" | "date" | "time" | "datetime" | "relativetime" | "custom";

export const FORMAT_KINDS: FormatKind[] = ["none", "number", "percent", "currency", "unit", "date", "time", "datetime", "relativetime", "custom"];

export function optionValue(options: Option[] | undefined, name: string): string | undefined {
  const o = options?.find((x) => x.name === name);
  if (!o) return undefined;
  return o.value.type === "literal" ? o.value.value : `$${o.value.name}`;
}

/** Sets (or with undefined/"" removes) an option; "$name" makes a variable reference. */
export function withOption(options: Option[], name: string, value: string | undefined): Option[] {
  const rest = options.filter((o) => o.name !== name);
  if (value === undefined || value === "") return rest;
  const v: Option["value"] = value.startsWith("$") && value.length > 1 ? { type: "variable-reference", name: value.slice(1) } : { type: "literal", value };
  const at = options.findIndex((o) => o.name === name);
  const next = { name, value: v };
  if (at === -1) return [...rest, next];
  return [...options.slice(0, at), next, ...options.slice(at + 1)];
}

export function kindOf(annotation: Annotation | undefined): FormatKind {
  if (!annotation) return "none";
  const style = optionValue(annotation.options, "style");
  switch (annotation.name) {
    case "number":
      if (style === "percent") return "percent";
      if (style === "currency") return "currency";
      if (style === "unit") return "unit";
      return "number";
    case "datetime": {
      const date = optionValue(annotation.options, "dateStyle");
      const time = optionValue(annotation.options, "timeStyle");
      if (time && !date) return "time";
      if (date && !time) return "date";
      return "datetime";
    }
    case "date":
      return "date";
    case "time":
      return "time";
    case "relativetime":
      return "relativetime";
    default:
      return "custom";
  }
}

const REGION_CURRENCY: Record<string, string> = {
  SE: "SEK", NO: "NOK", DK: "DKK", IS: "ISK", GB: "GBP", US: "USD", CA: "CAD", AU: "AUD", CH: "CHF", JP: "JPY",
  CN: "CNY", IN: "INR", BR: "BRL", PL: "PLN", CZ: "CZK", HU: "HUF", TR: "TRY", RU: "RUB", KR: "KRW", MX: "MXN",
};

/** A sensible currency for a language, e.g. sv → SEK, de → EUR. */
export function currencyFor(locale: string): string {
  try {
    const region = new Intl.Locale(locale).maximize().region ?? "";
    return REGION_CURRENCY[region] ?? "EUR";
  } catch {
    return "EUR";
  }
}

const COMMON_CURRENCIES = ["SEK", "EUR", "USD", "NOK", "DKK", "GBP", "ISK", "CHF", "JPY"];
const COMMON_UNITS = ["kilogram", "gram", "liter", "milliliter", "meter", "centimeter", "kilometer", "kilometer-per-hour", "celsius", "percent", "byte", "kilobyte", "megabyte", "gigabyte", "second", "minute", "hour", "day"];

function supported(kind: "currency" | "unit"): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  try {
    return intl.supportedValuesOf?.(kind) ?? [];
  } catch {
    return [];
  }
}

/** Currencies with the common ones first. */
export function currencies(): string[] {
  return [...new Set([...COMMON_CURRENCIES, ...supported("currency")])];
}

/** Intl's units with the common ones first. */
export function units(): string[] {
  return [...new Set([...COMMON_UNITS, ...supported("unit")])];
}

/** The annotation for a kind, keeping what still applies from the previous one. */
export function annotationFor(kind: FormatKind, previous: Annotation | undefined, locale: string): Annotation | undefined {
  const keep = (names: string[]) => (previous?.options ?? []).filter((o) => names.includes(o.name));
  const number = ["minimumFractionDigits", "maximumFractionDigits", "useGrouping", "notation", "signDisplay", "compactDisplay", "minimumIntegerDigits"];
  const literal = (name: string, value: string): Option => ({ name, value: { type: "literal", value } });
  const fn = (name: string, options: Option[]): Annotation => ({ type: "function-reference", name, options });
  switch (kind) {
    case "none":
      return undefined;
    case "number":
      return fn("number", keep(number));
    case "percent":
      return fn("number", [literal("style", "percent"), ...keep(number)]);
    case "currency":
      return fn("number", [
        literal("style", "currency"),
        literal("currency", optionValue(previous?.options, "currency") ?? currencyFor(locale)),
        ...keep([...number, "currencyDisplay"]),
      ]);
    case "unit":
      return fn("number", [literal("style", "unit"), literal("unit", optionValue(previous?.options, "unit") ?? "kilogram"), ...keep([...number, "unitDisplay"])]);
    case "date":
      return fn("datetime", [literal("dateStyle", optionValue(previous?.options, "dateStyle") ?? "medium"), ...keep(["timeZone"])]);
    case "time":
      return fn("datetime", [literal("timeStyle", optionValue(previous?.options, "timeStyle") ?? "short"), ...keep(["timeZone", "hour12"])]);
    case "datetime":
      return fn("datetime", [
        literal("dateStyle", optionValue(previous?.options, "dateStyle") ?? "medium"),
        literal("timeStyle", optionValue(previous?.options, "timeStyle") ?? "short"),
        ...keep(["timeZone", "hour12"]),
      ]);
    case "relativetime":
      return fn("relativetime", [literal("unit", "day"), literal("numeric", "auto")]);
    case "custom":
      return previous && kindOf(previous) === "custom" ? previous : fn("number", []);
  }
}

/** A few words for a placeholder chip: "SEK", "kg", "%", "date"… */
export function shortLabel(annotation: Annotation): string {
  const kind = kindOf(annotation);
  const o = (n: string) => optionValue(annotation.options, n);
  switch (kind) {
    case "currency":
      return o("currency") ?? "¤";
    case "unit":
      return unitLabel(o("unit") ?? "");
    case "percent":
      return "%";
    case "number":
      return o("maximumFractionDigits") === "0" || o("style") === "integer" ? m["fmt.integer"]() : m["fmt.number"]();
    case "date":
      return m["fmt.date"]();
    case "time":
      return m["fmt.time"]();
    case "datetime":
      return m["fmt.datetime"]();
    case "relativetime":
      return m["fmt.relativetime"]();
    default:
      return annotation.name === "plural" ? m["fmt.plural"]() : m["fmt.unknown"]({ name: annotation.name });
  }
}

/** "kilogram" → "kg", as the browser writes it in the UI language. */
export function unitLabel(unit: string): string {
  try {
    const parts = new Intl.NumberFormat(undefined, { style: "unit", unit, unitDisplay: "short" }).formatToParts(1);
    return parts.find((p) => p.type === "unit")?.value ?? unit;
  } catch {
    return unit;
  }
}

/** A sample value of the right type for a kind, for previews. */
export function sampleValue(kind: FormatKind): unknown {
  switch (kind) {
    case "percent":
      return 0.256;
    case "currency":
      return 1249.5;
    case "unit":
      return 1.5;
    case "number":
    case "custom":
      return 1234.567;
    case "date":
    case "time":
    case "datetime":
      return new Date().toISOString();
    case "relativetime":
      return 1;
    default:
      return "";
  }
}
