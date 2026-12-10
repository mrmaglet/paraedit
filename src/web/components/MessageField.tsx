import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Dropdown, Label, Popover, Spinner } from "@heroui/react";
import type { Cell, Declaration, Entry, MessageDraft, Variant } from "../../shared/types.ts";
import {
  addExact,
  pluralCategories,
  plainDraft,
  removeSelector,
  representative,
  selectorInfo,
  skeletonFor,
  sortDraft,
  type MessageProblem,
} from "../../shared/message.ts";
import { evaluate, type PreviewPart } from "../../shared/evaluate.ts";
import { nodeToText, textToPattern, tokenize, TextSyntaxError, type Annotation, type Expression } from "../../shared/text.ts";
import { cellIsEmpty } from "../../shared/filter.ts";
import { ApiError, describe, languageName, m } from "../i18n.ts";
import { shortLabel } from "../formatting.ts";
import { formatVariables } from "./CellEditor.tsx";
import { PatternEditor } from "./PatternEditor.tsx";
import { FormatEditor, inputClass } from "./FormatEditor.tsx";
import { MatchLabel, examplesText, problemText, selectorText } from "./Variants.tsx";
import { Flag } from "./Flag.tsx";
import { Check, Eye, Lock, Warning } from "./icons.tsx";

/** A cell as the message it is. */
export function cellDraft(cell: Cell): MessageDraft {
  return cell.variants ? { selectors: cell.selectors ?? [], variants: cell.variants } : plainDraft(cell.text);
}

const same = (a: MessageDraft, b: MessageDraft) => JSON.stringify(a) === JSON.stringify(b);

/** Replaces the placeholders of a variable in a text: those written exactly `raw`, or (without raw) all of them. */
export function replacePlaceholders(text: string, name: string, annotation: Annotation | undefined, raw?: string): string {
  const next = nodeToText({ type: "expression", arg: { type: "variable-reference", name }, ...(annotation ? { annotation } : {}) });
  return tokenize(text)
    .map((t) => {
      if (t.kind !== "expression" || t.node.arg.type !== "variable-reference" || t.node.arg.name !== name) return t.raw;
      if (raw !== undefined && t.raw !== raw) return t.raw;
      return next;
    })
    .join("");
}

/**
 * One language's message in the record. A plain message is one text; a
 * message with variants is a list of cases ("one", "= 0", "Otherwise"), each
 * with its text. Texts save when the field loses focus, structure changes
 * (adding or removing a case) at once. Under the field: the placeholders (click
 * one to choose its format), the live preview, and problems with a fix.
 */
export function MessageField(props: {
  entry: Entry;
  locale: string;
  isBase: boolean;
  cell: Cell | undefined;
  baseCell: Cell | undefined;
  mismatch: { absent: string[]; extra: string[] } | undefined;
  problems: MessageProblem[];
  /** Every language, for the format editor's results. */
  locales: string[];
  testValues: Record<string, unknown>;
  /** The key's input variables, offered when typing `{`. */
  variables: string[];
  onSave: (draft: MessageDraft, declarations?: Declaration[]) => Promise<void>;
  /** Formats a variable the same way in every language. */
  onFormatEverywhere: (name: string, annotation: Annotation | undefined) => Promise<void>;
  /** Opens the dialog that adds variation to every language. */
  onVary: () => void;
  /** Removes variation in every language. */
  onFlatten: () => void;
  onNext: () => void;
  onMove: (step: -1 | 1) => void;
  canMove: (step: -1 | 1) => boolean;
  /** Drag handle, shown before the flag; undefined for the pinned base language. */
  handle: ReactNode;
  /**
   * A key that doesn't exist yet: every change goes to onSave as it is typed,
   * nothing is reported as missing, and the cases are chosen for all languages
   * at once outside the field.
   */
  live?: boolean;
  /** What to suggest in an empty field; by default the base language's text. */
  placeholder?: (variant: Variant) => string | undefined;
}) {
  const { entry, locale, isBase, cell, baseCell, mismatch, problems, locales, testValues, variables, onSave, onFormatEverywhere, onVary, onFlatten, onNext, onMove, canMove, handle, live = false } = props;
  const { declarations } = entry;

  // A missing translation of a message with variants starts from the base language's cases.
  const saved = useMemo<MessageDraft>(() => {
    if (cell) return cellDraft(cell);
    if (baseCell?.variants) return skeletonFor(cellDraft(baseCell), declarations, locale);
    return plainDraft("");
  }, [cell, baseCell, declarations, locale]);
  const fieldId = useId();
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [justSaved, setJustSaved] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** The textarea the caret was last in, for inserting a variable. */
  const lastFocused = useRef<HTMLTextAreaElement | null>(null);
  const dirty = !same(draft, saved);
  const variantMessage = draft.selectors.length > 0;

  // Follow the files (a reload, or the save coming back) while nothing here is unsaved.
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (same(draft, lastSaved.current)) setDraft(saved);
    lastSaved.current = saved;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  const syntaxErrors = draft.variants.map((v) => {
    try {
      textToPattern(v.text);
      return undefined;
    } catch (e) {
      return e instanceof TextSyntaxError ? describe({ code: e.code, params: e.text ? { text: e.text } : {}, message: e.message }) : String(e);
    }
  });
  const syntaxError = syntaxErrors.find(Boolean);
  /** The case being typed in: what is wrong there is said when the field is left. */
  const [typing, setTyping] = useState<number>();
  const shownErrors = syntaxErrors.map((e, i) => (i === typing ? undefined : e));
  const shownError = error ?? shownErrors.find(Boolean);

  const save = async (next: MessageDraft, nextDeclarations?: Declaration[]): Promise<boolean> => {
    if (live) {
      void onSave(next, nextDeclarations);
      return true;
    }
    setSaving(true);
    setError(undefined);
    try {
      await onSave(next, nextDeclarations);
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1500);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : (e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Saves the texts typed, if any. */
  const commit = async (): Promise<boolean> => {
    if (!dirty) return true;
    // A new translation with every case still empty isn't worth a file change.
    if (!cell && draft.variants.every((v) => v.text === "")) return true;
    if (syntaxError) {
      setTyping(undefined);
      setError(syntaxError);
      return false;
    }
    return save(draft);
  };

  /** A change of structure: saved at once, with the texts typed so far. */
  const apply = (next: MessageDraft, nextDeclarations?: Declaration[]) => {
    if (syntaxErrors.some(Boolean)) {
      setError(syntaxError);
      return;
    }
    const sorted = sortDraft(next, nextDeclarations ?? declarations);
    setDraft(sorted);
    void save(sorted, nextDeclarations);
  };

  const setText = (index: number, text: string) => {
    const next = { ...draft, variants: draft.variants.map((v, i) => (i === index ? { ...v, text } : v)) };
    setDraft(next);
    setTyping(index);
    setError(undefined);
    if (live) void onSave(next);
  };

  const preview = useMemo(
    () => evaluate({ key: entry.key, declarations, selectors: draft.selectors, variants: draft.variants, locale, inputs: testValues }),
    [entry.key, declarations, draft, locale, testValues],
  );

  // Base language texts to show in empty fields, case by case.
  const placeholderFor = (variant: Variant): string => {
    const own = props.placeholder?.(variant);
    if (own) return own;
    if (!baseCell) return m["record.placeholder"]();
    if (!baseCell.variants) return baseCell.text || m["record.placeholder"]();
    const match = baseCell.variants.find((b) => draft.selectors.every((s) => (b.match[s] ?? "*") === (variant.match[s] ?? "*")));
    return (match ?? representative(baseCell.variants, baseCell.selectors ?? []))?.text || m["record.placeholder"]();
  };

  const textareas = () => [...(sectionRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea") ?? [])];
  const status = live ? undefined : !cell ? "missing" : cellIsEmpty(cell) ? "empty" : mismatch || problems.length ? "warning" : undefined;

  const label = (
    <div className="mb-1.5 flex items-center gap-2 text-sm">
      {handle}
      <Flag locale={locale} />
      <span className="font-medium">{languageName(locale)}</span>
      <span className="font-mono text-xs text-muted">{locale}</span>
      {isBase && <span className="rounded bg-default px-1.5 text-[11px] text-muted">{m["grid.base"]()}</span>}
      <span className="ml-auto flex items-center gap-1.5 text-xs">
        {saving && <Spinner size="sm" />}
        {justSaved && !saving && (
          <span className="flex items-center gap-1 text-success">
            <Check className="size-3.5" />
            {m["record.saved"]()}
          </span>
        )}
        {dirty && !saving && (cell || draft.variants.some((v) => v.text)) && <span className="text-muted">{m["record.unsaved"]()}</span>}
        {!dirty && status === "missing" && <span className="text-danger">{m["record.missing"]()}</span>}
        {!dirty && status === "empty" && <span className="text-warning">{m["grid.empty"]()}</span>}
        {!dirty && status === "warning" && <Warning className="size-3.5 text-warning" />}
      </span>
    </div>
  );

  // Messages paraglide-editor can't write back are shown as they are.
  if (cell && !cell.editable) {
    return (
      <section>
        {label}
        <div className="rounded-md border border-separator bg-surface-secondary/60 px-3 py-2 text-sm leading-relaxed text-muted">
          {cell.text}
          <Lock className="ml-1 inline size-3" aria-label={m["grid.read_only"]()} />
        </div>
      </section>
    );
  }

  const keyDown = (index: number) => (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const step = e.key === "ArrowUp" ? -1 : 1;
      if (canMove(step)) onMove(step);
    } else if (e.key === "Escape" && dirty) {
      e.preventDefault();
      setDraft(saved);
      setError(undefined);
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // The next case, then the next language.
      const next = textareas()[index + 1];
      if (next) next.focus();
      else void commit().then((ok) => ok && onNext());
    }
  };

  const editor = (variant: Variant, index: number, first: boolean) => (
    <PatternEditor
      value={variant.text}
      onValue={(text) => setText(index, text)}
      variables={variables}
      known={isBase || !baseCell || cellIsEmpty(baseCell) ? undefined : variables}
      id={first ? fieldId : undefined}
      data-locale={first ? locale : undefined}
      aria-label={`${entry.key} (${locale})${variantMessage ? ` – ${Object.values(variant.match).join(", ")}` : ""}`}
      lang={locale}
      rows={variantMessage ? 1 : 2}
      placeholder={placeholderFor(variant)}
      disabled={saving}
      aria-invalid={shownErrors[index] ? true : undefined}
      onFocus={(e) => (lastFocused.current = e.currentTarget)}
      onBlur={() => setTyping(undefined)}
      onKeyDown={keyDown(index)}
      sizeClassName={variantMessage ? "px-2.5 py-1.5 text-sm" : "px-3 py-2 text-sm"}
      boxClassName={`bg-field shadow-sm focus-within:border-field-border-focus focus-within:ring-2 focus-within:ring-focus/30 ${
        shownErrors[index] ? "border-danger/60" : status === "missing" && !dirty ? "border-danger/40" : !variant.text && cell && !live ? "border-warning/50" : live ? "border-separator" : "border-field-border"
      }`}
    />
  );

  return (
    <section
      ref={sectionRef}
      data-field={locale}
      className="group"
      onBlur={(e) => {
        // Save when the focus leaves the field, not when it moves between its cases.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void commit();
      }}
    >
      <label htmlFor={fieldId}>{label}</label>

      {variantMessage ? (
        <div className="overflow-visible rounded-lg border border-separator bg-surface-secondary/40">
          {!live && (
            <SelectorBar
              draft={draft}
              declarations={declarations}
              onRemove={(s) => apply(removeSelector(draft, s))}
              onVary={onVary}
              onFlatten={onFlatten}
            />
          )}
          <div className="divide-y divide-separator/60">
            {draft.variants.map((variant, i) => (
              <div
                key={JSON.stringify(variant.match)}
                className={`grid grid-cols-[minmax(7rem,11rem)_1fr_auto] items-start gap-2 px-2.5 py-1.5 ${
                  preview.variant === i ? "bg-accent-soft/30 shadow-[inset_3px_0_0_var(--color-accent)]" : ""
                }`}
              >
                <div className="pt-1.5">
                  <MatchLabel variant={variant} selectors={draft.selectors} declarations={declarations} locale={locale} />
                </div>
                {editor(variant, i, i === 0)}
                {!live && (
                  <button
                    type="button"
                    onClick={() => apply({ ...draft, variants: draft.variants.filter((_, j) => j !== i) })}
                    disabled={draft.variants.length <= 1}
                    title={m["variants.remove"]()}
                    aria-label={m["variants.remove"]()}
                    className="mt-1 rounded p-1 text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-default hover:text-danger disabled:invisible"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
          {!live && <AddCase draft={draft} declarations={declarations} locale={locale} entry={entry} onApply={apply} />}
        </div>
      ) : (
        editor(draft.variants[0] ?? { match: {}, text: "" }, 0, true)
      )}

      <Toolbar
        draft={draft}
        locale={locale}
        locales={locales}
        variables={variables}
        testValues={testValues}
        canVary={!variantMessage && !live}
        onInsertVariable={() => {
          const el = lastFocused.current?.isConnected ? lastFocused.current : textareas()[0];
          if (!el) return;
          el.focus();
          // Typed as if by the user, so the caret lands between the braces, the suggestions open and undo works.
          document.execCommand("insertText", false, "{}");
        }}
        onInsertMarkup={(open, close) => {
          const el = lastFocused.current?.isConnected ? lastFocused.current : textareas()[0];
          if (!el) return;
          const { selectionStart: start, selectionEnd: end } = el;
          el.focus();
          el.setSelectionRange(start, end);
          document.execCommand("insertText", false, `${open}${el.value.slice(start, end)}${close}`);
          // Around nothing: type the text between the tags next.
          if (start === end) requestAnimationFrame(() => el.setSelectionRange(start + open.length, start + open.length));
        }}
        onFormat={async (name, annotation, raw, everywhere) => {
          if (everywhere) {
            // Saves this field's typing first, then every language.
            if (await commit()) await onFormatEverywhere(name, annotation);
            return;
          }
          apply({ ...draft, variants: draft.variants.map((v) => ({ ...v, text: replacePlaceholders(v.text, name, annotation, raw) })) });
        }}
        onVary={onVary}
      />

      {/* For a new text without variables the preview would only repeat it. */}
      {(!live || (draft.variants.some((v) => v.text.trim()) && (variantMessage || preview.parts.some((p) => p.type !== "text")))) && <PreviewLine preview={preview} />}

      {shownError && <p className="mt-1 text-xs text-danger">{shownError}</p>}
      {mismatch && (mismatch.absent.length > 0 || mismatch.extra.length > 0) && !dirty && typing === undefined && (
        <p className="mt-1 text-xs text-warning">
          {mismatch.absent.length > 0 && <>{m["variables.absent"]({ variables: formatVariables(mismatch.absent) })} </>}
          {mismatch.extra.length > 0 && m["variables.extra"]({ variables: formatVariables(mismatch.extra) })}
        </p>
      )}
      {problems.length > 0 && !dirty && typing === undefined && (
        <ul className="mt-1.5 space-y-1">
          {problems.map((p, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2 text-xs text-warning">
              <Warning className="size-3.5 shrink-0" />
              <span>{problemText(p, locale)}</span>
              <Fix problem={p} draft={draft} onApply={apply} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** "Varies on: count of count ×, value of unit ×", and the variation menu. */
function SelectorBar(props: { draft: MessageDraft; declarations: Declaration[]; onRemove: (selector: string) => void; onVary: () => void; onFlatten: () => void }) {
  const { draft, declarations, onRemove, onVary, onFlatten } = props;
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-separator/60 px-2.5 py-1.5 text-xs">
      <span className="text-muted">{m["variants.varies_on"]()}</span>
      {draft.selectors.map((s) => {
        const info = selectorInfo(s, declarations);
        return (
          <span key={s} className="inline-flex items-center gap-1 rounded-full border border-separator bg-background py-0.5 pr-1 pl-2" title={s}>
            {selectorText(info)}
            <button
              type="button"
              onClick={() => onRemove(s)}
              className="rounded-full px-1 text-muted hover:bg-default hover:text-foreground"
              title={m["variants.remove_selector"]({ name: s })}
              aria-label={m["variants.remove_selector"]({ name: s })}
            >
              ×
            </button>
          </span>
        );
      })}
      <Dropdown>
        <Button size="sm" variant="ghost" className="ml-auto h-6 min-w-0 px-2 text-xs">
          ⋯
        </Button>
        <Dropdown.Popover placement="bottom end">
          <Dropdown.Menu
            aria-label={m["variants.make"]()}
            onAction={(key) => {
              if (key === "vary") onVary();
              if (key === "flatten") onFlatten();
            }}
          >
            <Dropdown.Item id="vary" textValue={m["variants.make"]()}>
              <div>
                <Label>{m["variants.make"]()}</Label>
                <p className="text-xs text-muted">{m["variants.make_hint"]()}</p>
              </div>
            </Dropdown.Item>
            <Dropdown.Item id="flatten" textValue={m["variants.flatten"]()}>
              <div>
                <Label>{m["variants.flatten"]()}</Label>
                <p className="text-xs text-muted">{m["variants.flatten_hint"]()}</p>
              </div>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );
}

/** Adds a variant matching `match` (other selectors: anything), with the fallback's text to start from. */
function withCase(draft: MessageDraft, match: Record<string, string>): MessageDraft {
  const full = Object.fromEntries(draft.selectors.map((s) => [s, match[s] ?? "*"]));
  if (draft.variants.some((v) => draft.selectors.every((s) => (v.match[s] ?? "*") === full[s]))) return draft;
  const fallback = representative(draft.variants, draft.selectors);
  return { ...draft, variants: [...draft.variants, { match: full, text: fallback?.text ?? "" }] };
}

/** The footer of a variant message: the cases it can still get. */
function AddCase(props: { draft: MessageDraft; declarations: Declaration[]; locale: string; entry: Entry; onApply: (draft: MessageDraft, declarations?: Declaration[]) => void }) {
  const { draft, declarations, locale, onApply } = props;
  const [adding, setAdding] = useState<{ kind: "exact" | "value"; selector: string; input: string }>();
  const [value, setValue] = useState("");
  const infos = draft.selectors.map((s) => selectorInfo(s, declarations));
  const buttons: ReactNode[] = [];
  for (const info of infos) {
    if (info.kind === "plural" || info.kind === "ordinal") {
      const ordinal = info.kind === "ordinal";
      const covered = new Set(draft.variants.map((v) => v.match[info.name]));
      for (const c of pluralCategories(locale, ordinal)) {
        if (c === "other" || covered.has(c)) continue;
        buttons.push(
          <button key={`${info.name}:${c}`} type="button" onClick={() => onApply(withCase(draft, { [info.name]: c }))} className={addClass}>
            + <span className="font-mono">{c}</span> <span className="text-muted">· {examplesText(locale, ordinal, c)}</span>
          </button>,
        );
      }
    }
  }
  const numberInputs = [...new Set(infos.filter((i) => (i.kind === "plural" || i.kind === "ordinal") && i.input).map((i) => i.input!))];
  for (const input of numberInputs) {
    buttons.push(
      <button key={`exact:${input}`} type="button" onClick={() => (setAdding({ kind: "exact", selector: input, input }), setValue(""))} className={addClass}>
        + {m["variants.add_exact"]()}
      </button>,
    );
  }
  for (const info of infos) {
    // An exact number on a count is added with "Exact number…" above.
    if (info.kind !== "value" || numberInputs.includes(info.input ?? "")) continue;
    buttons.push(
      <button key={`value:${info.name}`} type="button" onClick={() => (setAdding({ kind: "value", selector: info.name, input: info.input ?? info.name }), setValue(""))} className={addClass}>
        + {m["variants.add_value"]({ name: info.input ?? info.name })}
      </button>,
    );
  }
  if (buttons.length === 0) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!adding || !v || /[,=*]/.test(v)) return;
    if (adding.kind === "exact") {
      if (!Number.isFinite(Number(v))) return;
      const result = addExact({ declarations, messages: { [locale]: draft } }, adding.input, String(Number(v)), [locale]);
      onApply(result.messages[locale]!, result.declarations);
    } else {
      onApply(withCase(draft, { [adding.selector]: v }));
    }
    setAdding(undefined);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-separator/60 px-2.5 py-1.5 text-xs">
      <span className="text-muted">{m["variants.add"]()}:</span>
      {adding ? (
        <form onSubmit={submit} className="flex items-center gap-1.5">
          <input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), e.stopPropagation(), setAdding(undefined))}
            inputMode={adding.kind === "exact" ? "numeric" : "text"}
            placeholder={adding.kind === "exact" ? "0" : "kg"}
            aria-label={adding.kind === "exact" ? m["variants.exact_label"]({ name: adding.input }) : m["variants.value_label"]({ name: adding.input })}
            className={`${inputClass} h-7 w-28 font-mono`}
          />
          <Button size="sm" type="submit" className="h-7">
            {m["variants.add_button"]()}
          </Button>
          <Button size="sm" variant="ghost" className="h-7" onPress={() => setAdding(undefined)}>
            {m["vary.cancel"]()}
          </Button>
        </form>
      ) : (
        buttons
      )}
    </div>
  );
}

const addClass = "rounded-full border border-dashed border-separator px-2 py-0.5 hover:border-accent hover:bg-accent-soft/40 hover:text-accent-soft-foreground";

/** One-click fixes for problems that have an obvious one. */
function Fix(props: { problem: MessageProblem; draft: MessageDraft; onApply: (draft: MessageDraft) => void }) {
  const { problem, draft, onApply } = props;
  if (problem.code === "no_fallback") {
    return (
      <button type="button" className="rounded border border-warning/40 px-1.5 hover:bg-warning-soft" onClick={() => onApply(withCase(draft, {}))}>
        {m["problem.fix_fallback"]()}
      </button>
    );
  }
  if (problem.code === "plural_gap") {
    return (
      <button
        type="button"
        className="rounded border border-warning/40 px-1.5 hover:bg-warning-soft"
        onClick={() => onApply(problem.categories.reduce((d, c) => withCase(d, { [problem.selector]: c }), draft))}
      >
        {m["problem.fix_gap"]({ categories: problem.categories.join(", ") })}
      </button>
    );
  }
  return null;
}

/**
 * Under the field: its placeholders (click one to choose how it's shown), and
 * buttons to insert a variable or vary the text.
 */
function Toolbar(props: {
  draft: MessageDraft;
  locale: string;
  locales: string[];
  variables: string[];
  testValues: Record<string, unknown>;
  canVary: boolean;
  onInsertVariable: () => void;
  /** Puts markup tags around the selected text. */
  onInsertMarkup: (open: string, close: string) => void;
  onFormat: (name: string, annotation: Annotation | undefined, raw: string, everywhere: boolean) => void;
  onVary: () => void;
}) {
  const { draft, locale, locales, variables, testValues, canVary, onInsertVariable, onInsertMarkup, onFormat, onVary } = props;
  // Each placeholder once, as written.
  const placeholders = new Map<string, Expression>();
  for (const v of draft.variants) for (const t of tokenize(v.text)) if (t.kind === "expression" && t.node.arg.type === "variable-reference") placeholders.set(t.raw, t.node);
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
      {[...placeholders].map(([raw, node]) => (
        <PlaceholderChip key={raw} raw={raw} node={node} locale={locale} locales={locales} variables={variables} testValues={testValues} onFormat={onFormat} />
      ))}
      <button
        type="button"
        // Keep the caret where it is: the variable goes there.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onInsertVariable}
        title={m["ph.insert_hint"]()}
        className="rounded-full border border-dashed border-separator px-2 py-0.5 text-muted hover:border-accent hover:text-foreground"
      >
        + {m["ph.insert"]()}
      </button>
      <MarkupMenu onInsert={onInsertMarkup} />
      {canVary && (
        <button
          type="button"
          onClick={onVary}
          title={m["variants.make_hint"]()}
          className="rounded-full border border-dashed border-separator px-2 py-0.5 text-muted hover:border-accent hover:text-foreground"
        >
          ⑂ {m["variants.make"]()}
        </button>
      )}
    </div>
  );
}

/** Markup the app renders itself (Paraglide's parts API): the usual tags, put around the selected text. */
function MarkupMenu(props: { onInsert: (open: string, close: string) => void }) {
  const tags = [
    { id: "link", label: m["ph.markup_link"](), open: "{#link}", close: "{/link}" },
    { id: "strong", label: m["ph.markup_strong"](), open: "{#strong}", close: "{/strong}" },
    { id: "em", label: m["ph.markup_em"](), open: "{#em}", close: "{/em}" },
    { id: "br", label: m["ph.markup_br"](), open: "{#br/}", close: "" },
  ];
  return (
    <Dropdown>
      <Button
        size="sm"
        variant="ghost"
        className="h-auto min-w-0 rounded-full border border-dashed border-separator px-2 py-0.5 text-xs font-normal text-muted hover:border-accent hover:text-foreground"
      >
        + {m["ph.markup"]()}
      </Button>
      <Dropdown.Popover placement="bottom start">
        <p className="max-w-64 px-3 pt-2 text-xs text-muted">{m["ph.markup_intro"]()}</p>
        <Dropdown.Menu
          aria-label={m["ph.markup"]()}
          onAction={(id) => {
            const tag = tags.find((t) => t.id === id);
            // After the menu has closed and given the focus back.
            if (tag) setTimeout(() => props.onInsert(tag.open, tag.close), 50);
          }}
        >
          {tags.map((t) => (
            <Dropdown.Item key={t.id} id={t.id} textValue={t.label}>
              <Label>{t.label}</Label>
              <span className="ml-auto pl-4 font-mono text-xs text-muted">{t.close ? `${t.open}…${t.close}` : t.open}</span>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

function PlaceholderChip(props: {
  raw: string;
  node: Expression;
  locale: string;
  locales: string[];
  variables: string[];
  testValues: Record<string, unknown>;
  onFormat: (name: string, annotation: Annotation | undefined, raw: string, everywhere: boolean) => void;
}) {
  const { raw, node, locale, locales, variables, testValues, onFormat } = props;
  const [open, setOpen] = useState(false);
  const name = node.arg.type === "variable-reference" ? node.arg.name : "";
  return (
    <Popover isOpen={open} onOpenChange={setOpen}>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 min-w-0 gap-0 rounded-full bg-accent-soft px-2 font-mono text-xs text-accent-soft-foreground hover:bg-accent-soft/70"
        aria-label={m["ph.format_hint"]({ name })}
      >
        {`{${name}}`}
        {node.annotation ? <span className="var-fn">{shortLabel(node.annotation)}</span> : <span className="ml-1 font-sans opacity-60">✎</span>}
      </Button>
      <Popover.Content placement="bottom start" className="max-w-none">
        <Popover.Dialog aria-label={m["ph.format_hint"]({ name })}>
          <FormatEditor
            name={name}
            annotation={node.annotation}
            locale={locale}
            locales={locales}
            testValue={testValues[name]}
            variables={variables}
            onCancel={() => setOpen(false)}
            onApply={(annotation, everywhere) => {
              setOpen(false);
              onFormat(name, annotation, raw, everywhere);
            }}
          />
        </Popover.Dialog>
      </Popover.Content>
    </Popover>
  );
}

/** The classes of markup shown as formatting in the preview; other tags stay visible as tags. */
const MARKUP_STYLE: Record<string, string> = {
  b: "font-semibold",
  strong: "font-semibold",
  i: "italic",
  em: "italic",
  u: "underline",
  s: "line-through",
  del: "line-through",
};

type MarkupFrame = { name: string; key: number; style?: string; children: ReactNode[] };

/**
 * The preview's parts as nodes: bold and italic as they look, values highlighted,
 * other markup as tags. A tag that is never closed, or closes nothing open, stays a tag.
 */
function previewNodes(parts: PreviewPart[]): ReactNode[] {
  const root: MarkupFrame = { name: "", key: -1, children: [] };
  const stack: MarkupFrame[] = [root];
  const top = () => stack[stack.length - 1]!;
  const tag = (text: string, key: string) => (
    <span key={key} className="markup-token">
      {text}
    </span>
  );
  /** A frame as nodes: formatted when its style is known, else its tags around the children. */
  const close = (f: MarkupFrame, closed: boolean): ReactNode => {
    if (f.style) return <span key={f.key} className={f.style}>{f.children}</span>;
    return (
      <Fragment key={f.key}>
        {tag(`<${f.name}>`, `s${f.key}`)}
        {f.children}
        {closed && tag(`</${f.name}>`, `e${f.key}`)}
      </Fragment>
    );
  };
  parts.forEach((p, i) => {
    if (p.type === "text") top().children.push(<span key={i}>{p.value}</span>);
    else if (p.type === "value") {
      top().children.push(
        <span key={i} className="preview-value" data-missing={p.missing ? "" : undefined} title={`{${p.name}}`}>
          {p.value}
        </span>,
      );
    } else if (p.kind === "start") stack.push({ name: p.name, key: i, style: MARKUP_STYLE[p.name], children: [] });
    else if (p.kind === "standalone") top().children.push(p.name === "br" ? <br key={i} /> : tag(`<${p.name}/>`, `${i}`));
    else {
      // The innermost open tag of this name; any opened after it are closed unclosed.
      let at = stack.length - 1;
      while (at > 0 && stack[at]!.name !== p.name) at--;
      if (at === 0) {
        top().children.push(tag(`</${p.name}>`, `${i}`));
        return;
      }
      while (stack.length > at + 1) {
        const f = stack.pop()!;
        top().children.push(close(f, false));
      }
      const f = stack.pop()!;
      top().children.push(close(f, true));
    }
  });
  while (stack.length > 1) {
    const f = stack.pop()!;
    top().children.push(close(f, false));
  }
  return root.children;
}

/** "👁 Preview  You have 3 items in your cart.", with the values put in highlighted. The eye and the label share the panel's blue, the box is grey. */
export function PreviewLine(props: { preview: ReturnType<typeof evaluate>; compact?: boolean }) {
  const { preview, compact } = props;
  return (
    <div className={`flex items-baseline gap-2.5 rounded-md border border-separator bg-surface-secondary/50 px-2.5 py-1.5 text-sm ${compact ? "" : "mt-1.5"}`}>
      <span className="inline-flex shrink-0 items-baseline gap-1 text-xs font-medium text-accent-soft-foreground">
        <Eye className="size-3.5 self-center" />
        {m["preview.label"]()}
      </span>
      {preview.variant === undefined ? (
        <span className="text-xs text-warning">{m["preview.no_match"]()}</span>
      ) : preview.parts.every((p) => p.type === "text" && !p.value.trim()) ? (
        <span className="text-xs text-muted italic">{m["grid.empty"]()}</span>
      ) : (
        <span className="min-w-0 break-words">
          {previewNodes(preview.parts)}
          {preview.error && <span className="ml-2 text-xs text-danger">{m["format.error"]({ detail: preview.error })}</span>}
        </span>
      )}
    </div>
  );
}
