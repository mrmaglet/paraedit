import { useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { nodeToText, parsePlaceholder, type Annotation } from "../../shared/text.ts";
import { formatWith } from "../../shared/evaluate.ts";
import { RELATIVE_TIME_UNITS } from "../../shared/message.ts";
import { annotationFor, currencies, FORMAT_KINDS, kindOf, optionValue, sampleValue, units, withOption, type FormatKind } from "../formatting.ts";
import { languageName, m } from "../i18n.ts";
import { Flag } from "./Flag.tsx";

const KIND_LABEL: Record<FormatKind, () => string> = {
  none: () => m["format.kind_none"](),
  number: () => m["format.kind_number"](),
  percent: () => m["format.kind_percent"](),
  currency: () => m["format.kind_currency"](),
  unit: () => m["format.kind_unit"](),
  date: () => m["format.kind_date"](),
  time: () => m["format.kind_time"](),
  datetime: () => m["format.kind_datetime"](),
  relativetime: () => m["format.kind_relativetime"](),
  custom: () => m["format.kind_custom"](),
};

const STYLES = ["short", "medium", "long", "full"] as const;

/**
 * How one placeholder is shown: as it is, or as a number, price, measure,
 * date… The choices write Paraglide's formatter syntax; the result is shown
 * live for every language, with the text that goes into the file.
 */
export function FormatEditor(props: {
  name: string;
  annotation: Annotation | undefined;
  locale: string;
  /** Every language, to show the result in each. */
  locales: string[];
  /** The variable's test value, if it has one. */
  testValue: unknown;
  /** Other variables, which options can read ($name). */
  variables: string[];
  onApply: (annotation: Annotation | undefined, everyLanguage: boolean) => void;
  onCancel: () => void;
}) {
  const { name, locale, locales, variables, onApply, onCancel } = props;
  const [annotation, setAnnotation] = useState(props.annotation);
  const [everyLanguage, setEveryLanguage] = useState(false);
  const kind = kindOf(annotation);
  const [test, setTest] = useState(() => toInput(props.testValue ?? sampleValue(kind), kind));
  const [raw, setRaw] = useState<string>();
  const [rawError, setRawError] = useState(false);
  const id = useId();

  const placeholder = nodeToText({ type: "expression", arg: { type: "variable-reference", name }, ...(annotation ? { annotation } : {}) });
  const value = fromInput(test, kind);

  const setKind = (next: FormatKind) => {
    const a = annotationFor(next, annotation, locale);
    setAnnotation(a);
    setRaw(undefined);
    // A test value of the new type.
    if (inputType(next) !== inputType(kind)) setTest(toInput(sampleValue(next), next));
  };
  const opt = (n: string) => optionValue(annotation?.options, n);
  const set = (n: string, v: string | undefined) => {
    if (!annotation) return;
    setAnnotation({ ...annotation, options: withOption(annotation.options, n, v) });
    setRaw(undefined);
  };

  const results = useMemo(
    () =>
      [locale, ...locales.filter((l) => l !== locale)].map((l) => {
        if (!annotation) return { locale: l, value: String(value ?? ""), error: undefined };
        return { locale: l, ...formatWith(annotation, l, value) };
      }),
    [annotation, value, locale, locales],
  );
  const main = results[0]!;

  return (
    <div className="w-[26rem] max-w-[calc(100vw-2rem)] space-y-3 p-1 text-sm">
      <p className="font-medium">{m["format.title"]({ name: `{${name}}` })}</p>

      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={m["format.title"]({ name })}>
        {FORMAT_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === kind}
            onClick={() => setKind(k)}
            className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
              k === kind ? "border-accent bg-accent text-accent-foreground" : "border-separator hover:bg-default"
            }`}
          >
            {KIND_LABEL[k]()}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {kind === "none" && <p className="col-span-2 text-xs text-muted">{m["format.kind_none_hint"]()}</p>}

        {kind === "currency" && (
          <>
            <Field label={m["format.currency"]()}>
              <input
                list={`${id}-currencies`}
                value={opt("currency") ?? ""}
                onChange={(e) => set("currency", e.target.value.toUpperCase())}
                className={inputClass}
                spellCheck={false}
              />
              <datalist id={`${id}-currencies`}>
                {currencies().map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Field>
            <Field label={m["format.currency_display"]()}>
              <Select
                value={opt("currencyDisplay") ?? "symbol"}
                onChange={(v) => set("currencyDisplay", v === "symbol" ? undefined : v)}
                options={(["symbol", "narrowSymbol", "code", "name"] as const).map((d) => ({
                  value: d,
                  label: `${m[`format.display_${d}`]()} · ${formatWith({ ...annotation!, options: withOption(annotation!.options, "currencyDisplay", d) }, locale, 9.5).value}`,
                }))}
              />
            </Field>
          </>
        )}

        {kind === "unit" && (
          <>
            <Field label={m["format.unit"]()}>
              <input list={`${id}-units`} value={opt("unit") ?? ""} onChange={(e) => set("unit", e.target.value.trim())} className={inputClass} spellCheck={false} />
              <datalist id={`${id}-units`}>
                {units().map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </Field>
            <Field label={m["format.unit_display"]()}>
              <Select
                value={opt("unitDisplay") ?? "short"}
                onChange={(v) => set("unitDisplay", v === "short" ? undefined : v)}
                options={(["short", "long", "narrow"] as const).map((d) => ({
                  value: d,
                  label: `${m[`format.unit_${d}`]()} · ${formatWith({ ...annotation!, options: withOption(annotation!.options, "unitDisplay", d) }, locale, 5).value}`,
                }))}
              />
            </Field>
          </>
        )}

        {(kind === "number" || kind === "percent" || kind === "currency" || kind === "unit") && (
          <>
            <Field label={m["format.decimals_min"]()}>
              <input type="number" min={0} max={20} value={opt("minimumFractionDigits") ?? ""} onChange={(e) => set("minimumFractionDigits", e.target.value)} className={inputClass} />
            </Field>
            <Field label={m["format.decimals_max"]()}>
              <input type="number" min={0} max={20} value={opt("maximumFractionDigits") ?? ""} onChange={(e) => set("maximumFractionDigits", e.target.value)} className={inputClass} />
            </Field>
          </>
        )}

        {kind === "number" && (
          <>
            <Field label={m["format.notation"]()}>
              <Select
                value={opt("notation") ?? "standard"}
                onChange={(v) => set("notation", v === "standard" ? undefined : v)}
                options={(["standard", "compact", "scientific", "engineering"] as const).map((n) => ({
                  value: n,
                  label: `${m[`format.notation_${n}`]()} · ${formatWith({ type: "function-reference", name: "number", options: n === "standard" ? [] : [{ name: "notation", value: { type: "literal", value: n } }] }, locale, 1234567).value}`,
                }))}
              />
            </Field>
            <Field label={m["format.sign"]()}>
              <Select
                value={opt("signDisplay") ?? "auto"}
                onChange={(v) => set("signDisplay", v === "auto" ? undefined : v)}
                options={(["auto", "always", "exceptZero", "never"] as const).map((s) => ({ value: s, label: m[`format.sign_${s}`]() }))}
              />
            </Field>
            <label className="col-span-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={opt("useGrouping") !== "false"} onChange={(e) => set("useGrouping", e.target.checked ? undefined : "false")} />
              {m["format.grouping"]()}
            </label>
          </>
        )}

        {(kind === "date" || kind === "datetime") && (
          <Field label={m["format.date_style"]()}>
            <Select
              value={opt("dateStyle") ?? ""}
              onChange={(v) => set("dateStyle", v)}
              options={[
                ...(kind === "datetime" ? [{ value: "", label: m["format.style_none"]() }] : []),
                ...STYLES.map((s) => ({ value: s, label: safeFormat(locale, { dateStyle: s }) })),
              ]}
            />
          </Field>
        )}
        {(kind === "time" || kind === "datetime") && (
          <Field label={m["format.time_style"]()}>
            <Select
              value={opt("timeStyle") ?? ""}
              onChange={(v) => set("timeStyle", v)}
              options={[
                ...(kind === "datetime" ? [{ value: "", label: m["format.style_none"]() }] : []),
                ...STYLES.map((s) => ({ value: s, label: safeFormat(locale, { timeStyle: s }) })),
              ]}
            />
          </Field>
        )}

        {kind === "relativetime" && (
          <>
            <Field label={m["format.rt_unit"]()}>
              <Select
                value={opt("unit") ?? "day"}
                onChange={(v) => set("unit", v)}
                options={[
                  ...RELATIVE_TIME_UNITS.map((u) => ({ value: u, label: `${u} · ${safeRelative(locale, 2, u)}` })),
                  ...variables.filter((v) => v !== name).map((v) => ({ value: `$${v}`, label: m["format.rt_unit_from"]({ name: v }) })),
                ]}
              />
            </Field>
            <Field label={m["format.rt_style"]()}>
              <Select
                value={opt("style") ?? "long"}
                onChange={(v) => set("style", v === "long" ? undefined : v)}
                options={(["long", "short", "narrow"] as const).map((s) => ({ value: s, label: safeRelative(locale, 3, "month", s) }))}
              />
            </Field>
            <label className="col-span-2 flex items-center gap-2 text-xs">
              <input type="checkbox" checked={opt("numeric") === "auto"} onChange={(e) => set("numeric", e.target.checked ? "auto" : undefined)} />
              {m["format.rt_numeric"]()}
              <span className="text-muted">· {safeRelative(locale, 1, "day", "long", "auto")}</span>
            </label>
          </>
        )}

        {kind === "custom" && <p className="col-span-2 text-xs text-muted">{m["format.custom_hint"]({ example: "{n: number minimumIntegerDigits=2}" })}</p>}
        {annotation && kind === "custom" && !["number", "plural", "datetime", "date", "time", "relativetime", "icu:pound"].includes(annotation.name) && (
          <p className="col-span-2 text-xs text-warning">{m["format.unknown_function"]({ name: annotation.name })}</p>
        )}
      </div>

      {/* Try it: a test value, and what each language shows. */}
      <div className="rounded-lg bg-surface-secondary p-2.5">
        <div className="flex items-end gap-3">
          <Field label={m["format.test_value"]()} className="w-40 shrink-0">
            <input type={inputType(kind)} step="any" value={test} onChange={(e) => setTest(e.target.value)} className={inputClass} />
          </Field>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] text-muted">{m["format.result"]()}</div>
            <div className={`truncate text-lg leading-tight font-medium ${main.error ? "text-danger" : ""}`} title={main.value}>
              {main.error ? m["format.error"]({ detail: main.error }) : main.value || "–"}
            </div>
          </div>
        </div>
        {results.length > 1 && (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
            {results.slice(1).map((r) => (
              <span key={r.locale} className="inline-flex items-center gap-1" title={languageName(r.locale)}>
                <Flag locale={r.locale} />
                <span className={r.error ? "text-danger" : "text-foreground"}>{r.error ? "!" : r.value}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* The text in the file, editable for everything the choices above don't cover. */}
      <Field label={m["format.in_file"]()}>
        <input
          value={raw ?? placeholder}
          onChange={(e) => {
            setRaw(e.target.value);
            try {
              const body = e.target.value.trim().replace(/^\{|\}$/g, "");
              const node = parsePlaceholder(body);
              if (node.type !== "expression" || node.arg.type !== "variable-reference" || node.arg.name !== name) throw new Error("other");
              setAnnotation(node.annotation);
              setRawError(false);
            } catch {
              setRawError(true);
            }
          }}
          spellCheck={false}
          className={`${inputClass} font-mono text-xs ${raw !== undefined && rawError ? "border-danger" : ""}`}
        />
      </Field>

      <div className="flex items-center gap-2 border-t border-separator pt-2.5">
        {locales.length > 1 && (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={everyLanguage} onChange={(e) => setEveryLanguage(e.target.checked)} />
            {m["format.apply_all"]()}
          </label>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" onPress={onCancel}>
          {m["format.cancel"]()}
        </Button>
        <Button size="sm" isDisabled={raw !== undefined && rawError} onPress={() => onApply(annotation, everyLanguage)}>
          {m["format.apply"]()}
        </Button>
      </div>
    </div>
  );
}

export const inputClass =
  "h-8 w-full rounded-md border border-separator bg-background px-2 text-sm text-foreground outline-none hover:border-muted/50 focus:border-focus focus:ring-2 focus:ring-focus/30";

function Field(props: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-0.5 ${props.className ?? ""}`}>
      <span className="text-[11px] text-muted">{props.label}</span>
      {props.children}
    </label>
  );
}

export function Select(props: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; className?: string; "aria-label"?: string }) {
  return (
    <select aria-label={props["aria-label"]} value={props.value} onChange={(e) => props.onChange(e.target.value)} className={`${inputClass} pr-1 ${props.className ?? ""}`}>
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function inputType(kind: FormatKind): "number" | "datetime-local" | "text" {
  if (kind === "date" || kind === "time" || kind === "datetime") return "datetime-local";
  if (kind === "none" || kind === "custom") return "text";
  return "number";
}

/** A test value as an input's text. */
function toInput(value: unknown, kind: FormatKind): string {
  if (inputType(kind) === "datetime-local") {
    const d = new Date(value instanceof Date || typeof value === "string" || typeof value === "number" ? value : Date.now());
    if (Number.isNaN(d.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return value === undefined || value === null ? "" : String(value);
}

/** An input's text as the value the app would pass. */
function fromInput(text: string, kind: FormatKind): unknown {
  const type = inputType(kind);
  if (type === "number") return text === "" ? 0 : Number(text);
  if (type === "datetime-local") return text ? new Date(text).toISOString() : new Date().toISOString();
  // Text that looks like a number is passed as one (for "Other" functions).
  return text !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
}

function safeFormat(locale: string, options: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(locale, options).format(new Date());
  } catch {
    return JSON.stringify(options);
  }
}

function safeRelative(locale: string, value: number, unit: string, style: Intl.RelativeTimeFormatStyle = "long", numeric: "always" | "auto" = "always"): string {
  try {
    return new Intl.RelativeTimeFormat(locale, { style, numeric }).format(value, unit as Intl.RelativeTimeFormatUnit);
  } catch {
    return unit;
  }
}
