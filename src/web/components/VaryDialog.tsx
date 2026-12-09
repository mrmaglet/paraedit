import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button, Modal } from "@heroui/react";
import type { Declaration, Entry, MessageDraft } from "../../shared/types.ts";
import { addExact, makePlural, makeSelect, type Bundle } from "../../shared/message.ts";
import { languageName, m } from "../i18n.ts";
import type { VariableInfo } from "../variables.ts";
import { cellDraft } from "./MessageField.tsx";
import { MatchLabel } from "./Variants.tsx";
import { Flag } from "./Flag.tsx";
import { inputClass } from "./FormatEditor.tsx";

type Mode = "plural" | "ordinal" | "select" | "exact";

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/**
 * Gives a key different texts depending on a value: by count (plural), by
 * rank (ordinal), by value (select), or an exact number. Shows each
 * language's resulting cases before anything is written.
 */
export function VaryDialog(props: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  entry: Entry;
  /** Languages in display order. */
  locales: string[];
  variables: VariableInfo[];
  onApply: (messages: Record<string, MessageDraft>, declarations: Declaration[]) => Promise<void>;
}) {
  const { isOpen, onOpenChange, entry, locales, variables, onApply } = props;
  const numeric = variables.find((v) => v.type.kind === "number");
  const choice = variables.find((v) => v.type.kind === "choice");
  const [mode, setMode] = useState<Mode>("plural");
  const [variable, setVariable] = useState("");
  const [values, setValues] = useState("");
  const [number, setNumber] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // Fresh choices each time it opens.
  useEffect(() => {
    if (!isOpen) return;
    setMode("plural");
    setVariable(numeric?.name ?? "count");
    setValues(choice?.type.kind === "choice" ? choice.type.values.join(", ") : "");
    setNumber("0");
    setError(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const bundle: Bundle = useMemo(
    () => ({
      declarations: entry.declarations,
      messages: Object.fromEntries(Object.entries(entry.cells).filter(([, c]) => c.editable).map(([l, c]) => [l, cellDraft(c)])),
    }),
    [entry],
  );
  const valueList = values
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v && !/[=*]/.test(v));

  const problem = !NAME.test(variable)
    ? m["vary.need_variable"]()
    : mode === "select" && valueList.length === 0
      ? m["vary.need_values"]()
      : mode === "exact" && !/^-?\d+$/.test(number.trim())
        ? m["vary.need_number"]()
        : undefined;

  const result = useMemo((): Bundle | undefined => {
    if (problem) return undefined;
    switch (mode) {
      case "plural":
      case "ordinal":
        return makePlural(bundle, variable, mode === "ordinal");
      case "select":
        return makeSelect(bundle, variable, valueList);
      case "exact": {
        // An exact number goes with a count: make one if the message has none.
        const hasCount = Object.values(bundle.messages).some((d) => d.selectors.length > 0);
        const base = hasCount ? bundle : makePlural(bundle, variable, false);
        return addExact(base, variable, String(Number(number)), Object.keys(base.messages));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, variable, values, number, bundle, problem]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!result) return setError(problem);
    setBusy(true);
    try {
      await onApply(result.messages, result.declarations);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const options: { id: Mode; title: string; text: string }[] = [
    { id: "plural", title: m["vary.plural_title"](), text: m["vary.plural_text"]() },
    { id: "ordinal", title: m["vary.ordinal_title"](), text: m["vary.ordinal_text"]() },
    { id: "select", title: m["vary.select_title"](), text: m["vary.select_text"]() },
    { id: "exact", title: m["vary.exact_title"](), text: m["vary.exact_text"]() },
  ];

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="sm:max-w-2xl">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{m["vary.title"]()}</Modal.Heading>
            <p className="text-sm text-muted">{m["vary.intro"]()}</p>
          </Modal.Header>
          <Modal.Body>
            <form onSubmit={submit} className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={m["vary.title"]()}>
                {options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    role="radio"
                    aria-checked={mode === o.id}
                    onClick={() => {
                      setMode(o.id);
                      if (o.id === "select" && choice && !variables.some((v) => v.name === variable && v.type.kind === "choice")) setVariable(choice.name);
                      if (o.id !== "select" && numeric && variable !== numeric.name && variables.find((v) => v.name === variable)?.type.kind !== "number") setVariable(numeric.name);
                    }}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      mode === o.id ? "border-accent bg-accent-soft/50 ring-1 ring-accent" : "border-separator hover:bg-default/60"
                    }`}
                  >
                    <div className="font-medium">{o.title}</div>
                    <div className="mt-0.5 text-xs text-muted">{o.text}</div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[11px] text-muted">{m["vary.variable"]()}</span>
                  <input
                    list="vary-variables"
                    value={variable}
                    onChange={(e) => setVariable(e.target.value.trim())}
                    placeholder={m["vary.variable_placeholder"]()}
                    spellCheck={false}
                    className={`${inputClass} w-44 font-mono`}
                  />
                  <datalist id="vary-variables">
                    {variables.map((v) => (
                      <option key={v.name} value={v.name} />
                    ))}
                  </datalist>
                </label>
                {mode === "select" && (
                  <label className="flex min-w-48 flex-1 flex-col gap-0.5">
                    <span className="text-[11px] text-muted">{m["vary.values"]()}</span>
                    <input value={values} onChange={(e) => setValues(e.target.value)} placeholder={m["vary.values_placeholder"]()} spellCheck={false} className={`${inputClass} font-mono`} />
                  </label>
                )}
                {mode === "exact" && (
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[11px] text-muted">{m["vary.number"]()}</span>
                    <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" className={`${inputClass} w-24 font-mono`} />
                  </label>
                )}
              </div>

              <div>
                <p className="mb-1.5 text-xs font-medium text-muted">{m["vary.result"]()}</p>
                {result ? (
                  <div className="space-y-1.5 rounded-lg bg-surface-secondary p-2.5">
                    {locales
                      .filter((l) => result.messages[l])
                      .map((l) => {
                        const draft = result.messages[l]!;
                        return (
                          <div key={l} className="flex items-start gap-2">
                            <span className="flex w-28 shrink-0 items-center gap-1.5 pt-0.5 text-xs" title={languageName(l)}>
                              <Flag locale={l} />
                              <span className="truncate">{languageName(l)}</span>
                            </span>
                            <span className="flex flex-wrap gap-1">
                              {draft.variants.map((v) => (
                                <MatchLabel key={JSON.stringify(v.match)} variant={v} selectors={draft.selectors} declarations={result.declarations} locale={l} />
                              ))}
                            </span>
                          </div>
                        );
                      })}
                  </div>
                ) : (
                  <p className="text-xs text-warning">{problem}</p>
                )}
              </div>
              {error && <p className="text-xs text-danger">{error}</p>}
              <button type="submit" hidden />
            </form>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={() => onOpenChange(false)}>
              {m["vary.cancel"]()}
            </Button>
            <Button isDisabled={!result || busy} onPress={() => void submit()}>
              {m["vary.apply"]()}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
