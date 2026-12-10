import { useId, useState } from "react";
import type { Declaration } from "../../shared/types.ts";
import { expressionToText, selectorInfo } from "../../shared/message.ts";
import { m } from "../i18n.ts";
import { useStoredFlag } from "../state.ts";
import { codeSnippet, type VariableInfo } from "../variables.ts";
import { Check, ChevronDown, Copy, Eye } from "./icons.tsx";
import { inputClass } from "./FormatEditor.tsx";

/**
 * The preview's controls: a test value for each of the key's variables, which
 * drives the preview under every language (see PreviewLine, which shares its
 * icon and colour): a stepper for counts (so plural forms can be clicked
 * through), a list for select values, a date picker for dates. Apart from it,
 * folded: how the app calls the message, and derived variables in words.
 */
export function VariablesPanel(props: {
  entryKey: string;
  variables: VariableInfo[];
  declarations: Declaration[];
  values: Record<string, unknown>;
  onValue: (name: string, value: unknown) => void;
}) {
  const { entryKey, variables, declarations, values, onValue } = props;
  const derived = declarations.filter((d) => d.type === "local-variable");
  const code = codeSnippet(entryKey, values, variables);
  const [codeOpen, setCodeOpen] = useStoredFlag("code-open", false);
  const headingId = useId();
  const codeId = useId();

  if (variables.length === 0) {
    return <p className="rounded-lg border border-dashed border-separator px-3 py-2 text-xs text-muted">{m["vars.none"]({ brace: "{" })}</p>;
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <section aria-labelledby={headingId} className="preview-surface rounded-lg border px-3 py-3">
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id={headingId} className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent-soft-foreground">
            <Eye className="size-4" />
            {m["preview.label"]()}
          </h2>
          <p className="text-xs text-muted">{m["preview.hint"]()}</p>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {variables.map((v) => (
            <div key={v.name} className="flex items-center gap-2">
              <span className="var-token">{`{${v.name}}`}</span>
              <span className="text-xs text-muted">{typeLabel(v)}</span>
              <TestValue info={v} value={values[v.name]} onValue={(value) => onValue(v.name, value)} />
            </div>
          ))}
        </div>
      </section>

      <div className="text-xs">
        {/* Copy sits beside the toggle, so the code can be copied without unfolding it. */}
        <div className="flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            aria-expanded={codeOpen}
            aria-controls={codeId}
            onClick={() => setCodeOpen(!codeOpen)}
            className="inline-flex items-center gap-1 rounded py-0.5 pr-1 text-muted hover:text-foreground"
          >
            <ChevronDown className={`size-3.5 transition-transform ${codeOpen ? "" : "-rotate-90"}`} />
            {derived.length > 0 ? m["vars.code_and_derived"]() : m["vars.code"]()}
          </button>
          <CopyButton text={code} />
        </div>
        <div id={codeId} hidden={!codeOpen} className="mt-1.5 space-y-2 rounded-lg border border-separator px-3 py-2">
          <code className="block font-mono break-words">{code}</code>
          {derived.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted" title={m["vars.derived_hint"]()}>
              <span>{m["vars.derived"]()}</span>
              {derived.map((d) => (
                <span key={d.name} title={`local ${d.name} = ${d.type === "local-variable" ? expressionToText(d.value) : ""}`}>
                  <span className="font-mono text-foreground/80">{d.name}</span> = {derivedText(d, declarations)}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function typeLabel(v: VariableInfo): string {
  switch (v.type.kind) {
    case "number":
      return m["vars.type_number"]();
    case "date":
      return m["vars.type_date"]();
    case "choice":
      return m["vars.type_choice"]({ values: v.type.values.join(", ") });
    default:
      return m["vars.type_text"]();
  }
}

function derivedText(d: Declaration, declarations: Declaration[]): string {
  if (d.type !== "local-variable") return "";
  const info = selectorInfo(d.name, declarations);
  const input = info.input ?? "";
  if (info.kind === "plural") return m["vars.derived_plural"]({ input });
  if (info.kind === "ordinal") return m["vars.derived_ordinal"]({ input });
  if (info.kind === "value" && !d.value.annotation) return m["vars.derived_exact"]({ input });
  return m["vars.derived_other"]({ expression: expressionToText(d.value) });
}

function TestValue(props: { info: VariableInfo; value: unknown; onValue: (value: unknown) => void }) {
  const { info, value, onValue } = props;
  const label = m["vars.test"]({ name: info.name });
  switch (info.type.kind) {
    case "number": {
      const n = typeof value === "number" ? value : Number(value) || 0;
      return (
        <span className="inline-flex items-center rounded-md border border-field-border bg-field">
          <button type="button" className="px-2 text-muted hover:text-foreground" onClick={() => onValue(n - 1)} aria-label={`${label} −1`}>
            −
          </button>
          <input
            type="number"
            step="any"
            value={String(n)}
            onChange={(e) => onValue(e.target.value === "" ? 0 : Number(e.target.value))}
            aria-label={label}
            className="h-7 w-16 bg-transparent text-center text-sm tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
          />
          <button type="button" className="px-2 text-muted hover:text-foreground" onClick={() => onValue(n + 1)} aria-label={`${label} +1`}>
            +
          </button>
        </span>
      );
    }
    case "choice": {
      const values = info.type.values;
      const current = String(value ?? "");
      return (
        <span className="inline-flex items-center gap-1">
          <select aria-label={label} value={values.includes(current) ? current : "__other"} onChange={(e) => onValue(e.target.value === "__other" ? "" : e.target.value)} className={`${inputClass} h-7 w-auto`}>
            {values.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
            <option value="__other">…</option>
          </select>
          {!values.includes(current) && <input aria-label={label} value={current} onChange={(e) => onValue(e.target.value)} className={`${inputClass} h-7 w-20`} />}
        </span>
      );
    }
    case "date": {
      const d = new Date(String(value ?? ""));
      const pad = (x: number) => String(x).padStart(2, "0");
      const local = Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return <input type="datetime-local" aria-label={label} value={local} onChange={(e) => e.target.value && onValue(new Date(e.target.value).toISOString())} className={`${inputClass} h-7 w-auto`} />;
    }
    default:
      return <input aria-label={label} value={String(value ?? "")} onChange={(e) => onValue(e.target.value)} className={`${inputClass} h-7 w-32`} />;
  }
}

function CopyButton(props: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex shrink-0 items-center gap-1 rounded px-1 text-muted hover:text-foreground"
      onClick={() => {
        void navigator.clipboard?.writeText(props.text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      {copied ? m["vars.copied"]() : m["vars.copy"]()}
    </button>
  );
}
