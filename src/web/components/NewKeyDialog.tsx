import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertDialog, Button, Kbd, Modal, Spinner, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import type { Catalog, CreateRequest, Entry, MessageDraft, Variant } from "../../shared/types.ts";
import {
  checkKey,
  draftToCell,
  guessInput,
  indexKeys,
  nearestSource,
  remember,
  revary,
  shape,
  textInputs,
  toCreate,
  VARIABLE_NAME,
  type KeyCheck,
  type KeyIndex,
  type Remembered,
  type Variation,
  type VariationKind,
} from "../../shared/create.ts";
import { entryIssues, parentOf } from "../../shared/filter.ts";
import { isFallback, plainDraft, selectorInfo, tryPattern, type Bundle } from "../../shared/message.ts";
import { ApiError, describe, m } from "../i18n.ts";
import { keyVariables, useTestValues } from "../variables.ts";
import { ChipInput } from "./ChipInput.tsx";
import { inputClass, Select } from "./FormatEditor.tsx";
import { Check, Warning } from "./icons.tsx";
import { KeyPathField, Levels } from "./KeyPathField.tsx";
import { ManyKeysForm } from "./ManyKeysForm.tsx";
import { MessageField, replacePlaceholders } from "./MessageField.tsx";
import { VariablesPanel } from "./VariablesPanel.tsx";

export type CreateFormProps = {
  catalog: Catalog;
  index: KeyIndex;
  /** Languages shown in the table, the base language first. */
  locales: string[];
  /** What the key starts with: a folder with its dot, or a whole key. */
  initial: string;
  onCreate: (request: CreateRequest) => Promise<Entry[]>;
  /** The keys are made: close and show them. */
  onDone: (keys: string[]) => void;
  onCancel: () => void;
  /** Whether there is something typed that closing would lose. */
  onDirty: (dirty: boolean) => void;
  hidden: boolean;
};

/**
 * Adds keys without touching the JSON: one at a time, with everything a
 * message can be (variables, formats, plural forms, values), or a list of
 * plain texts at once. New levels are made by typing a dot.
 */
export function NewKeyDialog(props: {
  /** What the key starts with; undefined: closed. */
  initial: string | undefined;
  onClose: () => void;
  catalog: Catalog;
  locales: string[];
  onCreate: (request: CreateRequest) => Promise<Entry[]>;
  onDone: (keys: string[]) => void;
  onOpenKey: (key: string) => void;
}) {
  const { initial, onClose, catalog, onCreate, onDone, onOpenKey } = props;
  const isOpen = initial !== undefined;
  /** What to do once "discard?" is answered with yes. */
  const [discarding, setDiscarding] = useState<{ then: () => void }>();
  const dirty = useRef({ one: false, many: false });
  const index = useMemo(() => indexKeys(catalog.entries.map((e) => e.key)), [catalog.entries]);
  const locales = useMemo(() => [catalog.baseLocale, ...props.locales.filter((l) => l !== catalog.baseLocale)], [catalog.baseLocale, props.locales]);

  const leave = (then: () => void) => (dirty.current.one || dirty.current.many ? setDiscarding({ then }) : then());
  const onDirty = useCallback((form: "one" | "many", value: boolean) => void (dirty.current[form] = value), []);

  const shared = { catalog, index, locales, initial: initial ?? "", onCreate, onDone, onCancel: () => leave(onClose) };
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && leave(onClose)}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="sm:max-w-4xl">
          <Modal.CloseTrigger />
          <Forms {...shared} onDirty={onDirty} onOpenKey={(key) => leave(() => onOpenKey(key))} />
        </Modal.Dialog>
      </Modal.Container>
      <AlertDialog.Backdrop isOpen={discarding !== undefined} onOpenChange={(open) => !open && setDiscarding(undefined)}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-sm">
            <AlertDialog.Header>
              <AlertDialog.Heading>{m["create.discard_title"]()}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="text-sm">{m["create.discard_text"]()}</AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="secondary" onPress={() => setDiscarding(undefined)}>
                {m["create.keep"]()}
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  setDiscarding(undefined);
                  discarding?.then();
                }}
              >
                {m["create.discard"]()}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </Modal.Backdrop>
  );
}

/** The two ways to add. Made anew each time the dialog opens, so it always starts with one key. */
function Forms(props: Omit<CreateFormProps, "hidden" | "onDirty"> & { onDirty: (form: "one" | "many", dirty: boolean) => void; onOpenKey: (key: string) => void }) {
  const { onDirty, onOpenKey, ...shared } = props;
  const [mode, setMode] = useState<"one" | "many">("one");
  /** The list is made the first time it is shown, then both are kept, so switching loses nothing. */
  const [manySeen, setManySeen] = useState(false);
  const onDirtyOne = useCallback((dirty: boolean) => onDirty("one", dirty), [onDirty]);
  const onDirtyMany = useCallback((dirty: boolean) => onDirty("many", dirty), [onDirty]);
  return (
    <>
      <Modal.Header className="flex-row flex-wrap items-center gap-4 pr-10">
        <Modal.Heading>{m["create.title"]()}</Modal.Heading>
        <ToggleButtonGroup
          aria-label={m["create.mode_label"]()}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[mode]}
          onSelectionChange={(keys) => {
            const next = [...keys][0] === "many" ? "many" : "one";
            setMode(next);
            if (next === "many") setManySeen(true);
          }}
          size="sm"
        >
          <ToggleButton id="one">
            <span className="btn-label">{m["create.mode_one"]()}</span>
          </ToggleButton>
          <ToggleButton id="many">
            <span className="btn-label">{m["create.mode_many"]()}</span>
          </ToggleButton>
        </ToggleButtonGroup>
      </Modal.Header>
      <OneKeyForm {...shared} onDirty={onDirtyOne} hidden={mode !== "one"} onOpenKey={onOpenKey} />
      {manySeen && <ManyKeysForm {...shared} onDirty={onDirtyMany} hidden={mode !== "many"} />}
    </>
  );
}

/** Why a key can't be created, in words. */
export function keyErrorText(check: KeyCheck): string | undefined {
  switch (check.error?.code) {
    case "empty":
      return m["create.error_empty"]();
    case "empty_level":
      return m["create.error_empty_level"]();
    case "invalid_level":
      return m["create.error_invalid"]({ level: check.error.level });
    case "exists":
      return m["create.error_exists"]();
    default:
      return undefined;
  }
}

/** Which files new keys go to; only a question when the project has several sets. */
export function SourceSelect(props: { patterns: string[]; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted">
      <span className="shrink-0">{m["create.source_label"]()}</span>
      <Select value={props.value} onChange={props.onChange} options={props.patterns.map((p) => ({ value: p, label: p }))} className="w-auto font-mono text-xs" />
    </label>
  );
}

type Draft = { bundle: Bundle; variation: Variation; remembered: Remembered };

const PLAIN: Variation = { kind: "plain", input: "", values: [], exact: [] };

function emptyDraft(locales: string[]): Draft {
  return { bundle: { declarations: [], messages: Object.fromEntries(locales.map((l) => [l, plainDraft("")])) }, variation: PLAIN, remembered: {} };
}

const hasText = (draft: Draft) => Object.values(draft.bundle.messages).some((d) => d.variants.some((v) => v.text.trim() !== ""));

function OneKeyForm(props: CreateFormProps & { onOpenKey: (key: string) => void }) {
  const { catalog, index, locales, initial, onCreate, onDone, onCancel, onDirty, hidden, onOpenKey } = props;
  const { baseLocale } = catalog;
  const [key, setKey] = useState(initial);
  const [sourceChoice, setSource] = useState<string>();
  const [draft, setDraft] = useState(() => emptyDraft(catalog.locales));
  /** The latest draft: leaving a field by submitting changes it after this render. */
  const latest = useRef(draft);
  const update = (change: (draft: Draft) => Draft) => {
    latest.current = change(latest.current);
    setDraft(latest.current);
  };
  const { bundle, variation } = draft;
  /** The variable's name as typed; it takes effect when the field is left. */
  const [input, setInput] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [created, setCreated] = useState<string[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const keyRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const check = useMemo(() => checkKey(key, index), [key, index]);
  const keyError = keyErrorText(check);
  // A name half typed isn't a mistake until you try to create it.
  const showKeyError = keyError !== undefined && (attempted || check.error?.code === "exists" || check.error?.code === "invalid_level");
  const source = sourceChoice ?? nearestSource(key, catalog.entries) ?? catalog.patterns[0];

  const dirty = hasText(draft);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  // The draft as the entry it will be, so the form's own parts can show it.
  const entry = useMemo<Entry>(
    () => ({ key, declarations: bundle.declarations, cells: Object.fromEntries(Object.entries(bundle.messages).map(([l, d]) => [l, draftToCell(d, bundle.declarations)])) }),
    [key, bundle],
  );
  const issues = useMemo(() => entryIssues(entry, catalog.locales, baseLocale), [entry, catalog.locales, baseLocale]);
  const variables = useMemo(() => keyVariables(entry, baseLocale), [entry, baseLocale]);
  const [testValues, setTestValue] = useTestValues("(new)", variables);
  const names = useMemo(() => variables.map((v) => v.name), [variables]);

  const setMessages = (change: (locale: string, draft: MessageDraft) => MessageDraft) =>
    update((d) => ({ ...d, bundle: { ...d.bundle, messages: Object.fromEntries(Object.entries(d.bundle.messages).map(([l, x]) => [l, change(l, x)])) } }));
  const reshape = (change: Partial<Variation>) =>
    update((d) => {
      const next = { ...d.variation, ...change };
      const remembered = remember(d.bundle, d.remembered);
      return { bundle: shape(d.bundle, next, remembered), variation: next, remembered };
    });
  const setKind = (kind: VariationKind) => {
    if (kind === variation.kind) return;
    const guess = kind === "plain" ? "" : guessInput(kind, textInputs(latest.current.bundle));
    setInput(guess);
    reshape({ kind, input: guess });
  };
  const commitInput = () => {
    if (!VARIABLE_NAME.test(input) || input === latest.current.variation.input) return;
    update((d) => {
      const remembered = remember(d.bundle, d.remembered);
      return { bundle: revary(d.bundle, d.variation, input, remembered), variation: { ...d.variation, input }, remembered };
    });
  };

  const badInput = variation.kind !== "plain" && !VARIABLE_NAME.test(input);
  const noValues = variation.kind === "select" && variation.values.length === 0;

  const focusFirstText = () => bodyRef.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();

  const submit = async (another: boolean) => {
    if (busy) return;
    // Fields that take effect when left (the variable's name, a half-typed value) do so now.
    (document.activeElement as HTMLElement | null)?.blur();
    const current = latest.current;
    setAttempted(true);
    setError(undefined);
    const focus = (selector: string) => requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(selector)?.focus());
    if (check.error) return void requestAnimationFrame(() => keyRef.current?.focus());
    if (badInput) return focus(`#${CSS.escape(`${id}-variable`)}`);
    if (current.variation.kind === "select" && current.variation.values.length === 0) return focus(`[data-values] input`);
    if (Object.values(current.bundle.messages).some((d) => d.variants.some((v) => tryPattern(v.text) === undefined))) {
      setShowHidden(true);
      setError(m["create.fix_texts"]());
      return focus('textarea[aria-invalid="true"]');
    }
    setBusy(true);
    try {
      await onCreate({ keys: [toCreate(key, current.bundle, baseLocale)], ...(catalog.patterns.length > 1 && source ? { source } : {}) });
      if (!another) return onDone([key]);
      // The next key starts in the same folder.
      setCreated((list) => [key, ...list]);
      const folder = parentOf(key);
      setKey(folder ? `${folder}.` : "");
      setInput("");
      update(() => emptyDraft(catalog.locales));
      setAttempted(false);
      bodyRef.current?.scrollTo({ top: 0 });
      requestAnimationFrame(() => keyRef.current?.focus());
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const hiddenLocales = catalog.locales.filter((l) => !locales.includes(l));
  const fields = showHidden ? [...locales, ...hiddenLocales] : locales;
  const base = entry.cells[baseLocale];

  const placeholder = (variant: Variant): string => {
    const { selectors } = bundle.messages[baseLocale] ?? plainDraft("");
    const variable = `{${variation.input}}`;
    if (variation.kind === "plain") return m["create.ph_plain"]();
    if (variation.kind === "select") {
      return isFallback(variant, selectors) ? m["create.ph_otherwise"]() : m["create.ph_value"]({ variable: variation.input, value: variant.match[selectors[0]!] ?? "" });
    }
    const cases = selectors.flatMap((s) => {
      const value = variant.match[s] ?? "*";
      return value === "*" ? [] : [{ kind: selectorInfo(s, bundle.declarations).kind, value }];
    });
    if (cases.some((c) => c.kind === "value")) return m["create.ph_exact"]();
    if (variation.kind === "ordinal") return m["create.ph_ordinal"]({ variable });
    return cases.some((c) => c.value === "one") ? m["create.ph_one"]({ variable }) : m["create.ph_other"]({ variable });
  };

  const kinds: { id: VariationKind; title: string; text: string }[] = [
    { id: "plain", title: m["create.plain_title"](), text: m["create.plain_text"]({ example: "{name}" }) },
    { id: "plural", title: m["vary.plural_title"](), text: m["vary.plural_text"]() },
    { id: "ordinal", title: m["vary.ordinal_title"](), text: m["vary.ordinal_text"]() },
    { id: "select", title: m["vary.select_title"](), text: m["vary.select_text"]() },
  ];
  const kindRefs = useRef<(HTMLButtonElement | null)[]>([]);

  return (
    <FormShell
      hidden={hidden}
      bodyRef={bodyRef}
      onSubmit={submit}
      footer={
        <>
          {error && (
            <p role="alert" className="mr-auto text-sm text-danger">
              {error}
            </p>
          )}
          <Button variant="ghost" onPress={onCancel}>
            {m["create.cancel"]()}
          </Button>
          <Button variant="secondary" isDisabled={busy} onPress={() => void submit(true)}>
            {m["create.submit_next"]()}
          </Button>
          <Button isDisabled={busy} onPress={() => void submit(false)} data-create>
            {busy && <Spinner size="sm" color="current" />}
            {m["create.submit"]()}
            <Kbd className="ml-1 hidden sm:inline-flex">
              <Kbd.Content>Ctrl+Enter</Kbd.Content>
            </Kbd>
          </Button>
        </>
      }
    >
      {created.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-success-soft px-3 py-2 text-xs text-success-soft-foreground">
          <Check className="size-3.5" />
          {m["create.created"]()}
          {created.map((k) => (
            <span key={k} className="font-mono">
              {k}
            </span>
          ))}
        </div>
      )}

      <section>
        <KeyPathField
          ref={keyRef}
          label={m["create.key_label"]()}
          value={key}
          onValue={setKey}
          index={index}
          placeholder={m["create.key_placeholder"]()}
          invalid={showKeyError}
          onEnter={focusFirstText}
          autoFocus
          describedBy={`${id}-key`}
        />
        <div id={`${id}-key`} className="mt-1.5 space-y-1.5 text-xs">
          <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
            {check.levels.some((l) => l.name) ? <Levels check={check} keyLast /> : <p className="text-muted">{m["create.key_hint"]()}</p>}
            {catalog.patterns.length > 1 && source && <SourceSelect patterns={catalog.patterns} value={source} onChange={setSource} />}
          </div>
          {showKeyError && (
            <p className="text-danger">
              {keyError}{" "}
              {check.error?.code === "exists" && (
                <button type="button" className="underline underline-offset-2" onClick={() => onOpenKey(key)}>
                  {m["create.open_existing"]()}
                </button>
              )}
            </p>
          )}
          {!check.error && check.underText && <p className="text-muted">{m["create.under_text"]({ parent: check.underText })}</p>}
          {!check.error && check.overFolder > 0 && (
            <p className="flex gap-1.5 text-warning">
              <Warning className="mt-px size-3.5 shrink-0" />
              {m["create.over_folder"]({ key, count: check.overFolder, suggestion: `${key}.title` })}
            </p>
          )}
        </div>
      </section>

      <section>
        <h3 id={`${id}-kind`} className="mb-1.5 text-sm font-medium">
          {m["create.kind_label"]()}
        </h3>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4" role="radiogroup" aria-labelledby={`${id}-kind`}>
          {kinds.map((k, i) => (
            <button
              key={k.id}
              ref={(el) => void (kindRefs.current[i] = el)}
              type="button"
              role="radio"
              aria-checked={variation.kind === k.id}
              tabIndex={variation.kind === k.id ? 0 : -1}
              onClick={() => setKind(k.id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
                if (!step) return;
                e.preventDefault();
                const next = (i + step + kinds.length) % kinds.length;
                setKind(kinds[next]!.id);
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
                  onChange={(e) => setInput(e.target.value.trim())}
                  onBlur={commitInput}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
                    e.preventDefault();
                    commitInput();
                    focusFirstText();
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
                    onValues={(values) => reshape({ values })}
                    parse={(v) => (/[=*]/.test(v) || v === "other" ? undefined : v)}
                    error={m["create.chip_value"]()}
                    placeholder={m["vary.values_placeholder"]()}
                    invalid={attempted && noValues}
                  />
                </div>
              ) : (
                <div className="flex min-w-60 flex-1">
                  <ChipInput
                    key="exact"
                    label={m["create.exact_label"]()}
                    hint={m["create.exact_hint"]()}
                    values={variation.exact}
                    onValues={(exact) => reshape({ exact })}
                    parse={(v) => (/^-?\d+$/.test(v) ? String(Number(v)) : undefined)}
                    error={m["create.chip_number"]()}
                    placeholder="0"
                    inputMode="numeric"
                  />
                </div>
              )}
            </div>
            <p className="mt-2 text-[11px] text-muted">{m["create.combine_hint"]()}</p>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div>
          <h3 className="text-sm font-medium">{m["create.texts_heading"]()}</h3>
          <p className="text-xs text-muted">{m["create.texts_hint"]()}</p>
        </div>
        <VariablesPanel entryKey={key} variables={variables} declarations={bundle.declarations} values={testValues} onValue={setTestValue} />
        {fields.map((locale, i) => (
          <MessageField
            key={`${created.length}:${locale}`}
            live
            entry={entry}
            locale={locale}
            isBase={locale === baseLocale}
            cell={entry.cells[locale]}
            baseCell={locale === baseLocale ? undefined : base}
            mismatch={issues.mismatch.find((x) => x.locale === locale)}
            problems={issues.problems.find((x) => x.locale === locale)?.problems ?? []}
            locales={catalog.locales}
            testValues={testValues}
            variables={names}
            placeholder={locale === baseLocale ? placeholder : undefined}
            onSave={async (next) => {
              setError(undefined);
              setMessages((l, d) => (l === locale ? next : d));
            }}
            onFormatEverywhere={async (name, annotation) =>
              setMessages((_, d) => ({ ...d, variants: d.variants.map((v) => ({ ...v, text: replacePlaceholders(v.text, name, annotation) })) }))
            }
            onVary={() => {}}
            onFlatten={() => {}}
            onNext={() => {
              const next = bodyRef.current?.querySelector<HTMLTextAreaElement>(`section[data-field="${CSS.escape(fields[i + 1] ?? "")}"] textarea`);
              if (next) next.focus();
              else bodyRef.current?.parentElement?.querySelector<HTMLElement>("[data-create]")?.focus();
            }}
            onMove={() => {}}
            canMove={() => false}
            handle={undefined}
          />
        ))}
        {hiddenLocales.length > 0 && !showHidden && (
          <button type="button" onClick={() => setShowHidden(true)} className="text-xs text-muted underline underline-offset-2 hover:text-foreground">
            {m["create.show_hidden"]({ locales: hiddenLocales.join(", ") })}
          </button>
        )}
      </section>
    </FormShell>
  );
}

/** A form's scrolling body and its footer in the dialog; Ctrl+Enter creates (with Shift: and goes on to the next). */
export function FormShell(props: {
  hidden: boolean;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  onSubmit: (another: boolean) => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={props.hidden ? "hidden" : "contents"}
      onKeyDownCapture={(e) => {
        if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        e.stopPropagation();
        props.onSubmit(e.shiftKey);
      }}
    >
      <Modal.Body ref={props.bodyRef} className="space-y-6 px-1 pt-3 pb-4 text-sm text-foreground">
        {props.children}
      </Modal.Body>
      <Modal.Footer className="flex-wrap items-center">{props.footer}</Modal.Footer>
    </div>
  );
}
