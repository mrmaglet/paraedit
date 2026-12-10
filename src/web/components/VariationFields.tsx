import { useRef, type ReactNode } from "react";
import { VARIABLE_NAME, type Variation, type VariationKind } from "../../shared/create.ts";
import { m } from "../i18n.ts";
import { ChipInput } from "./ChipInput.tsx";
import { inputClass } from "./FormatEditor.tsx";

/** The kinds of text in words. */
export function variationKinds(): { id: VariationKind; title: string; text: string }[] {
  return [
    { id: "plain", title: m["create.plain_title"](), text: m["create.plain_text"]({ example: "{name}" }) },
    { id: "plural", title: m["vary.plural_title"](), text: m["vary.plural_text"]() },
    { id: "ordinal", title: m["vary.ordinal_title"](), text: m["vary.ordinal_text"]() },
    { id: "select", title: m["vary.select_title"](), text: m["vary.select_text"]() },
  ];
}

/**
 * What kind of text a key is, for all its languages: the same always, or by
 * count, rank or value, with the variable and the cases that go with it. The
 * same for a new key and in the record.
 */
export function VariationFields(props: {
  /** Prefix for element ids; the variable's field is `${id}-variable`. */
  id: string;
  /** Id of the heading that names the choice. */
  labelledBy: string;
  variation: Variation;
  onKind: (kind: VariationKind) => void;
  onChange: (change: { values: string[] } | { exact: string[] }) => void;
  /** The variable's name as typed. */
  input: string;
  onInput: (name: string) => void;
  onInputBlur?: () => void;
  onInputEnter: () => void;
  /** Variables to suggest. */
  names: string[];
  /** Whether to mark a missing list of values. */
  needValues: boolean;
  /** Under the fields: how to vary on more than one thing. */
  hint: ReactNode;
}) {
  const { id, labelledBy, variation, onKind, onChange, input, onInput, onInputBlur, onInputEnter, names, needValues, hint } = props;
  const kinds = variationKinds();
  const kindRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const badInput = !VARIABLE_NAME.test(input);
  return (
    <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4" role="radiogroup" aria-labelledby={labelledBy}>
        {kinds.map((k, i) => (
          <button
            key={k.id}
            ref={(el) => void (kindRefs.current[i] = el)}
            type="button"
            role="radio"
            aria-checked={variation.kind === k.id}
            tabIndex={variation.kind === k.id ? 0 : -1}
            onClick={() => onKind(k.id)}
            onKeyDown={(e) => {
              if (e.altKey) return;
              const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const next = (i + step + kinds.length) % kinds.length;
              onKind(kinds[next]!.id);
              kindRefs.current[next]?.focus();
            }}
            className={`flex flex-col justify-start rounded-lg border p-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
              variation.kind === k.id ? "border-accent bg-accent-soft/50 ring-1 ring-accent" : "border-separator hover:bg-default/60"
            }`}
          >
            <div className="text-sm font-medium">{k.title}</div>
            <div className="mt-0.5 text-xs text-muted">{k.text}</div>
          </button>
        ))}
      </div>
      {variation.kind !== "plain" && (
        <div className="mt-2 rounded-lg bg-surface-secondary p-3">
          <div className="flex flex-wrap items-start gap-3">
            <div className="w-48">
              <label htmlFor={`${id}-variable`} className="mb-0.5 block text-[11px] text-muted">
                {variation.kind === "select" ? m["create.variable_value"]() : m["create.variable_number"]()}
              </label>
              <input
                id={`${id}-variable`}
                list={`${id}-variables`}
                value={input}
                onChange={(e) => onInput(e.target.value.trim())}
                onBlur={onInputBlur}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
                  e.preventDefault();
                  onInputEnter();
                }}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={badInput || undefined}
                className={`${inputClass} font-mono ${badInput ? "border-danger/60" : ""}`}
              />
              <datalist id={`${id}-variables`}>
                {names.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <p className={`mt-0.5 text-[11px] ${badInput ? "text-danger" : "text-muted"}`}>{badInput ? m["vary.need_variable"]() : m["create.variable_hint"]()}</p>
            </div>
            {variation.kind === "select" ? (
              <div data-values className="flex min-w-60 flex-1">
                <ChipInput
                  key="values"
                  label={m["create.values_label"]()}
                  hint={m["create.values_hint"]()}
                  values={variation.values}
                  onValues={(values) => onChange({ values })}
                  parse={(v) => (/[=*]/.test(v) || v === "other" ? undefined : v)}
                  error={m["create.chip_value"]()}
                  placeholder={m["vary.values_placeholder"]()}
                  invalid={needValues && variation.values.length === 0}
                />
              </div>
            ) : (
              <div className="flex min-w-60 flex-1">
                <ChipInput
                  key="exact"
                  label={m["create.exact_label"]()}
                  hint={m["create.exact_hint"]()}
                  values={variation.exact}
                  onValues={(exact) => onChange({ exact })}
                  parse={(v) => (/^-?\d+$/.test(v) ? String(Number(v)) : undefined)}
                  error={m["create.chip_number"]()}
                  placeholder="0"
                  inputMode="numeric"
                />
              </div>
            )}
          </div>
          <div className="mt-2 text-[11px] text-muted">{hint}</div>
        </div>
      )}
    </>
  );
}
