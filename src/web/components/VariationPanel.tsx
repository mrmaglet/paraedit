import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, Spinner } from "@heroui/react";
import type { Entry } from "../../shared/types.ts";
import { draftToCell, guessInput, VARIABLE_NAME, type Variation, type VariationKind } from "../../shared/create.ts";
import type { Bundle } from "../../shared/message.ts";
import { bundleInputs, bundleSelectors, changeVariation, entryBundle, readVariation, renameVariable, type Change } from "../../shared/revise.ts";
import { ApiError, describe, languageName, m } from "../i18n.ts";
import { useStoredFlag } from "../state.ts";
import { codeSnippet, keyVariables, type VariableInfo } from "../variables.ts";
import { Flag } from "./Flag.tsx";
import { inputClass } from "./FormatEditor.tsx";
import { ChevronDown, Warning } from "./icons.tsx";
import { selectorText } from "./Variants.tsx";
import { VariationFields, variationKinds } from "./VariationFields.tsx";

const sameVariation = (a: Variation, b: Variation) => JSON.stringify(a) === JSON.stringify(b);

type Props = {
  entry: Entry;
  baseLocale: string;
  variables: VariableInfo[];
  testValues: Record<string, unknown>;
  /** Changes every language and saves. Gets the messages as last saved. */
  onChange: (change: (bundle: Bundle) => Bundle) => Promise<void>;
  /** Opens the dialog that varies on one more thing. */
  onVary: () => void;
};

/**
 * What kind of text the key is, chosen for all languages as when it was
 * created. The key may be in use, so a change is first shown with what it
 * means (the app's call, texts that go away), and made when it is accepted.
 */
export function VariationPanel(props: Props) {
  const bundle = useMemo(() => entryBundle(props.entry), [props.entry]);
  const saved = useMemo(() => readVariation(bundle), [bundle]);
  const [open, setOpen] = useStoredFlag("kind-open", true);
  const id = useId();
  const locked = Object.values(props.entry.cells).some((c) => !c.editable);
  const selectors = bundleSelectors(bundle);
  const summary = saved?.kind === "plain" || selectors.length === 0 ? m["create.plain_title"]() : selectors.map(selectorText).join(", ");
  // Starts over when the key's variation changes: by a change made here, in one language, or in the files.
  const version = JSON.stringify([props.entry.key, saved ?? selectors]);
  return (
    <section aria-labelledby={`${id}-heading`} data-variation>
      <h2 className="text-sm font-medium">
        <button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 rounded pr-1 text-left">
          <ChevronDown className={`size-3.5 text-muted transition-transform ${open ? "" : "-rotate-90"}`} />
          <span id={`${id}-heading`}>{m["create.kind_label"]()}</span>
          {!open && <span className="ml-1 font-normal text-muted">{summary}</span>}
        </button>
      </h2>
      <div id={`${id}-body`} hidden={!open} className="mt-1.5">
        {locked ? (
          <p className="text-xs text-muted">{m["change.locked"]()}</p>
        ) : saved ? (
          <OneVariation key={version} {...props} bundle={bundle} saved={saved} labelledBy={`${id}-heading`} />
        ) : (
          <SeveralVariations key={version} {...props} bundle={bundle} />
        )}
      </div>
    </section>
  );
}

function OneVariation(props: Props & { bundle: Bundle; saved: Variation; labelledBy: string }) {
  const { bundle, saved, labelledBy, onVary } = props;
  const [draft, setDraft] = useState(saved);
  const id = useId();
  const inputs = useMemo(() => bundleInputs(bundle), [bundle]);
  const applyRef = useRef<HTMLButtonElement>(null);

  const setKind = (kind: VariationKind) => {
    if (kind === draft.kind) return;
    if (kind === saved.kind) return setDraft(saved);
    const number = (k: VariationKind) => k === "plural" || k === "ordinal";
    const input = kind === "plain" ? "" : number(kind) && number(draft.kind) ? draft.input : guessInput(kind, inputs);
    setDraft({ ...draft, kind, input });
  };

  const problem =
    draft.kind === "plain"
      ? undefined
      : !VARIABLE_NAME.test(draft.input)
        ? m["vary.need_variable"]()
        : bundle.declarations.some((d) => d.type === "local-variable" && d.name === draft.input)
          ? m["change.taken"]({ name: draft.input })
          : draft.kind === "select" && draft.values.length === 0
            ? m["vary.need_values"]()
            : undefined;

  return (
    <>
      <VariationFields
        id={id}
        labelledBy={labelledBy}
        variation={draft}
        onKind={setKind}
        onChange={(change) => setDraft((d) => ({ ...d, ...change }))}
        input={draft.input}
        onInput={(input) => setDraft((d) => ({ ...d, input }))}
        onInputEnter={() => applyRef.current?.focus()}
        names={inputs}
        needValues={false}
        hint={
          <>
            {m["change.combine_hint"]()}{" "}
            <button type="button" onClick={onVary} className="underline underline-offset-2 hover:text-foreground">
              {m["variants.make"]()}
            </button>
          </>
        }
      />
      {!sameVariation(draft, saved) && (
        <PendingChange
          {...props}
          applyRef={applyRef}
          problem={problem}
          renamed={saved.kind !== "plain" && draft.kind !== "plain" && saved.input !== draft.input ? { [draft.input]: saved.input } : {}}
          change={(b) => changeVariation(b, readVariation(b) ?? saved, draft)}
          onUndo={() => setDraft(saved)}
        />
      )}
    </>
  );
}

/** A key that varies on several things: its variables can be renamed; the cases are chosen per language below. */
function SeveralVariations(props: Props & { bundle: Bundle }) {
  const { bundle, onVary } = props;
  const [names, setNames] = useState<Record<string, string>>({});
  const applyRef = useRef<HTMLButtonElement>(null);
  const selectors = bundleSelectors(bundle);
  const inputs = [...new Set(selectors.flatMap((s) => s.input ?? []))];
  const renames = Object.entries(names).filter(([from, to]) => from !== to);
  const taken = new Set([...bundleInputs(bundle), ...bundle.declarations.map((d) => d.name)]);
  const clash = renames.find(([, to], i) => taken.has(to) || renames.some(([, other], j) => j !== i && other === to));
  const problem = renames.some(([, to]) => !VARIABLE_NAME.test(to)) ? m["vary.need_variable"]() : clash ? m["change.taken"]({ name: clash[1] }) : undefined;
  return (
    <>
      <div className="rounded-lg bg-surface-secondary p-3">
        <div className="flex flex-wrap gap-3">
          {inputs.map((input) => (
            <label key={input} className="flex w-48 flex-col gap-0.5">
              <span className="text-[11px] text-muted">
                {selectors
                  .filter((s) => s.input === input)
                  .map(selectorText)
                  .join(", ")}
              </span>
              <input
                value={names[input] ?? input}
                onChange={(e) => setNames({ ...names, [input]: e.target.value.trim() })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  applyRef.current?.focus();
                }}
                spellCheck={false}
                autoComplete="off"
                className={`${inputClass} font-mono`}
              />
            </label>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-muted">
          {m["change.several"]()}{" "}
          <button type="button" onClick={onVary} className="underline underline-offset-2 hover:text-foreground">
            {m["variants.make"]()}
          </button>
        </p>
      </div>
      {renames.length > 0 && (
        <PendingChange
          {...props}
          applyRef={applyRef}
          problem={problem}
          renamed={Object.fromEntries(renames.map(([from, to]) => [to, from]))}
          change={(b) => ({ bundle: renames.reduce((next, [from, to]) => renameVariable(next, from, to), b), lost: [] })}
          onUndo={() => setNames({})}
        />
      )}
    </>
  );
}

/** What a change means, and the buttons to make it or not. */
function PendingChange(
  props: Props & {
    bundle: Bundle;
    /** Why the change can't be made yet. */
    problem: string | undefined;
    /** New variable names and what they were called. */
    renamed: Record<string, string>;
    change: (bundle: Bundle) => Change;
    onUndo: () => void;
    applyRef: React.RefObject<HTMLButtonElement | null>;
  },
) {
  const { entry, baseLocale, variables, testValues, bundle, problem, renamed, change, onChange, onUndo, applyRef } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const result = problem ? undefined : change(bundle);

  let code: { before: string; after: string } | undefined;
  if (result) {
    const { declarations, messages } = result.bundle;
    const next = keyVariables({ key: entry.key, declarations, cells: Object.fromEntries(Object.entries(messages).map(([l, d]) => [l, draftToCell(d, declarations)])) }, baseLocale);
    const names = (list: VariableInfo[]) => list.map((v) => v.name).sort().join();
    if (names(next) !== names(variables) || Object.keys(renamed).length) {
      const values = Object.fromEntries(next.map((v) => [v.name, testValues[v.name] ?? testValues[renamed[v.name] ?? ""] ?? v.sample]));
      code = { before: codeSnippet(entry.key, testValues, variables), after: codeSnippet(entry.key, values, next) };
    }
  }

  // Esc backs out of the change before the record, wherever the focus is. On the document, so it comes before the record's own on the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || (e.target as HTMLElement).closest?.("[role=dialog], [role=alertdialog], [role=listbox]")) return;
      e.preventDefault();
      onUndo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const apply = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onChange((b) => change(b).bundle);
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={m["change.pending"]()}
      className="mt-2 space-y-2.5 rounded-lg border border-separator p-3 text-xs"
    >
      {code && (
        <div role="alert" className="space-y-1.5">
          <p className="flex gap-1.5 text-warning">
            <Warning className="mt-px size-3.5 shrink-0" />
            {m["change.code_warning"]()}
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pl-5">
            <dt className="text-muted">{m["change.before"]()}</dt>
            <dd className="font-mono break-words">{code.before}</dd>
            <dt className="text-muted">{m["change.after"]()}</dt>
            <dd className="font-mono break-words">{code.after}</dd>
          </dl>
        </div>
      )}
      {result && result.lost.length > 0 && (
        <div className="space-y-1.5">
          <p className="flex gap-1.5 text-warning">
            <Warning className="mt-px size-3.5 shrink-0" />
            {m["change.lost"]()}
          </p>
          <ul className="max-h-40 space-y-1 overflow-auto pl-5">
            {result.lost.map(({ locale, text }) => (
              <li key={`${locale}:${text}`} className="flex items-baseline gap-1.5" title={languageName(locale)}>
                <Flag locale={locale} />
                <span className="font-mono text-muted">{locale}</span>
                <span className="min-w-0 break-words">{text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <p className={`mr-auto ${problem || error ? "text-danger" : "text-muted"}`}>{problem ?? error ?? m["change.pending"]()}</p>
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={onUndo}>
          {m["change.undo"]()}
        </Button>
        <Button ref={applyRef} size="sm" isDisabled={!result || busy} onPress={() => void apply()}>
          {busy && <Spinner size="sm" color="current" />}
          {m["change.apply"]()}
        </Button>
      </div>
    </div>
  );
}
