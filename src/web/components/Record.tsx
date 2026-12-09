import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Kbd, Spinner } from "@heroui/react";
import type { Cell, Entry } from "../../shared/types.ts";
import { cellIsEmpty, type Issues } from "../../shared/filter.ts";
import { checkDraft, formatVariables } from "./CellEditor.tsx";
import { MessageText } from "./MessageText.tsx";
import { Flag } from "./Flag.tsx";
import { ArrowLeft, Check, ChevronDown, ChevronUp, Copy, Lock, Warning } from "./icons.tsx";
import { ApiError, describe, languageName, m } from "../i18n.ts";

/**
 * One key as a form: a field per language, top to bottom, base language first.
 * Shows the languages the header shows; the hidden ones are listed at the end.
 */
export function Record(props: {
  entry: Entry;
  issues: Issues;
  locales: string[];
  hiddenLocales: string[];
  baseLocale: string;
  /** 0-based place of the key in the table's rows, and their count; undefined when the key is not among them. */
  position: { index: number; total: number } | undefined;
  onSave: (key: string, locale: string, text: string) => Promise<void>;
  onClose: () => void;
  /** Opens the previous (-1) or next (1) key of the table. */
  onStep: (step: -1 | 1) => void;
  onScope: (scope: string) => void;
  onShowLocale: (locale: string) => void;
}) {
  const { entry, issues, locales, hiddenLocales, baseLocale, position, onSave, onClose, onStep, onScope, onShowLocale } = props;
  const formRef = useRef<HTMLDivElement>(null);
  const base = entry.cells[baseLocale];
  const segments = entry.key.split(".");
  const canStep = (step: -1 | 1) => position !== undefined && position.index + step >= 0 && position.index + step < position.total;

  // A new key starts at its first gap, so stepping through "Missing" goes straight to the work.
  useEffect(() => {
    const gap = locales.find((l) => l !== baseLocale && (issues.missing.includes(l) || issues.empty.includes(l)));
    if (!gap) return;
    formRef.current?.querySelector<HTMLTextAreaElement>(`textarea[data-locale="${CSS.escape(gap)}"]`)?.focus();
    // Only when the key changes, not on every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key]);

  // Alt+↑/↓ step through the keys, Esc goes back to the table (a field takes Esc first while it has changes).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const step = e.key === "ArrowUp" ? -1 : 1;
        if (!canStep(step)) return;
        e.preventDefault();
        // Blurring saves the field being edited before it goes away.
        (document.activeElement as HTMLElement | null)?.blur();
        onStep(step);
      } else if (e.key === "Escape" && !(e.target as HTMLElement).closest("[role=dialog], [role=listbox], input")) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        onClose();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const focusField = (from: string) => {
    const fields = [...(formRef.current?.querySelectorAll<HTMLTextAreaElement>("textarea[data-locale]") ?? [])];
    const i = fields.findIndex((f) => f.dataset["locale"] === from);
    fields[i + 1]?.focus();
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-separator bg-background/95 px-4 py-2 backdrop-blur">
        <Button size="sm" variant="ghost" onPress={onClose}>
          <ArrowLeft className="size-3.5" />
          {m["record.back"]()}
        </Button>
        <KeyPath segments={segments} onScope={onScope} />
        <CopyKey entryKey={entry.key} />
        {entry.source && <span className="font-mono text-xs text-muted">{entry.source}</span>}
        <div className="ml-auto flex items-center gap-1">
          {position && (
            <span className="mr-1 text-xs text-muted tabular-nums">
              {m["record.position"]({ index: position.index + 1, total: position.total })}
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            isDisabled={!canStep(-1)}
            aria-label={m["record.previous"]()}
            onPress={() => onStep(-1)}
          >
            <ChevronUp className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            isDisabled={!canStep(1)}
            aria-label={m["record.next"]()}
            onPress={() => onStep(1)}
          >
            <ChevronDown className="size-4" />
          </Button>
        </div>
      </div>

      <div ref={formRef} className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6">
        {!position && <p className="rounded-md bg-surface-secondary px-3 py-2 text-xs text-muted">{m["record.not_in_list"]()}</p>}
        {locales.map((locale) => (
          <Field
            // Keyed by key too, so a draft never carries over to the next key.
            key={`${entry.key}\u0000${locale}`}
            entryKey={entry.key}
            locale={locale}
            isBase={locale === baseLocale}
            cell={entry.cells[locale]}
            baseCell={locale === baseLocale ? undefined : base}
            mismatch={issues.mismatch.find((x) => x.locale === locale)}
            onSave={(text) => onSave(entry.key, locale, text)}
            onNext={() => focusField(locale)}
          />
        ))}

        {hiddenLocales.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-separator pt-4 text-xs text-muted">
            <span className="mr-1">{m["record.hidden_locales"]()}</span>
            {hiddenLocales.map((locale) => (
              <button
                key={locale}
                type="button"
                onClick={() => onShowLocale(locale)}
                title={m["record.show_locale"]({ language: languageName(locale) })}
                className="inline-flex items-center gap-1.5 rounded-full border border-separator px-2 py-0.5 font-mono hover:bg-default hover:text-foreground"
              >
                <Flag locale={locale} className="opacity-60" />
                {locale}
                {!entry.cells[locale] && <span className="size-1.5 rounded-full bg-danger" aria-label={m["grid.missing"]()} />}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function KeyPath(props: { segments: string[]; onScope: (scope: string) => void }) {
  const { segments, onScope } = props;
  return (
    <h1 className="flex min-w-0 flex-wrap items-center font-mono text-sm">
      {segments.map((segment, i) => {
        const last = i === segments.length - 1;
        const path = segments.slice(0, i + 1).join(".");
        return (
          <span key={path} className="flex items-center">
            {i > 0 && <span className="text-muted">.</span>}
            {last ? (
              <span className="px-0.5 font-semibold">{segment}</span>
            ) : (
              <button
                type="button"
                onClick={() => onScope(path)}
                title={m["grid.show_only"]({ path })}
                className="rounded px-0.5 text-muted hover:bg-default hover:text-accent"
              >
                {segment}
              </button>
            )}
          </span>
        );
      })}
    </h1>
  );
}

function CopyKey(props: { entryKey: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={m["grid.copy_key"]({ key: props.entryKey })}
      title={m["grid.copy_key"]({ key: props.entryKey })}
      className="rounded p-0.5 text-muted hover:text-foreground"
      onClick={() => {
        void navigator.clipboard?.writeText(props.entryKey).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/**
 * A language's field. Saves when it loses focus; Enter saves and moves to the
 * next language, Shift+Enter is a new line, Esc undoes the changes.
 */
function Field(props: {
  entryKey: string;
  locale: string;
  isBase: boolean;
  cell: Cell | undefined;
  baseCell: Cell | undefined;
  mismatch: { absent: string[]; extra: string[] } | undefined;
  onSave: (text: string) => Promise<void>;
  onNext: () => void;
}) {
  const { entryKey, locale, isBase, cell, baseCell, mismatch, onSave, onNext } = props;
  const saved = cell?.text ?? "";
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [justSaved, setJustSaved] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const dirty = draft !== saved;

  // Follow the files (a reload, or the save coming back) while there is nothing unsaved here.
  const lastSaved = useRef(saved);
  useEffect(() => {
    if (draft === lastSaved.current) setDraft(saved);
    lastSaved.current = saved;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  const baseVariables = baseCell && !cellIsEmpty(baseCell) ? baseCell.variables : undefined;
  const { syntaxError, diff } = checkDraft(draft, baseVariables);
  const status = !cell ? "missing" : cellIsEmpty(cell) ? "empty" : mismatch ? "warning" : undefined;

  const commit = async (): Promise<boolean> => {
    if (!dirty) return true;
    if (syntaxError) {
      setError(syntaxError);
      return false;
    }
    setSaving(true);
    try {
      await onSave(draft);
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

  const label = (
    <div className="mb-1.5 flex items-center gap-2 text-sm">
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
        {dirty && !saving && <span className="text-muted">{m["record.unsaved"]()}</span>}
        {!dirty && status === "missing" && <span className="text-danger">{m["record.missing"]()}</span>}
        {!dirty && status === "empty" && <span className="text-warning">{m["grid.empty"]()}</span>}
        {!dirty && status === "warning" && <Warning className="size-3.5 text-warning" />}
      </span>
    </div>
  );

  // Messages paraedit can't edit yet are shown as they are.
  if (cell && (!cell.editable || cell.variants)) {
    return (
      <section>
        {label}
        <div className="rounded-md border border-separator bg-surface-secondary/60 px-3 py-2 text-sm leading-relaxed text-muted">
          {cell.variants ? (
            <>
              <div className="mb-1 flex items-center gap-1 text-[11px] tracking-wide uppercase">
                <Lock className="size-3" /> {m["grid.variant_count"]({ count: cell.variants.length })}
              </div>
              {cell.variants.map((v, i) => (
                <div key={i}>
                  <span className="mr-1.5 font-mono text-[11px]">{v.match}</span>
                  <MessageText text={v.text} />
                </div>
              ))}
              <p className="mt-1.5 text-xs">{m["grid.variants_read_only"]()}</p>
            </>
          ) : (
            <>
              <MessageText text={cell.text} />
              <Lock className="ml-1 inline size-3" aria-label={m["grid.read_only"]()} />
            </>
          )}
        </div>
      </section>
    );
  }

  const placeholder = baseCell && !baseCell.variants && baseCell.text ? baseCell.text : m["record.placeholder"]();
  return (
    <section>
      <label htmlFor={`field-${locale}`}>{label}</label>
      <textarea
        ref={ref}
        id={`field-${locale}`}
        data-locale={locale}
        aria-label={`${entryKey} (${locale})`}
        value={draft}
        rows={2}
        spellCheck
        lang={locale}
        placeholder={placeholder}
        disabled={saving}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(undefined);
        }}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Escape" && dirty) {
            e.preventDefault();
            setDraft(saved);
            setError(undefined);
          } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commit().then((ok) => ok && onNext());
          }
        }}
        className={`block w-full resize-none rounded-md border bg-field px-3 py-2 text-sm leading-relaxed text-field-foreground shadow-sm outline-none placeholder:text-muted/50 focus:border-field-border-focus focus:ring-2 focus:ring-focus/30 ${
          status === "missing" && !dirty ? "border-danger/40" : status === "empty" && !dirty ? "border-warning/50" : "border-field-border"
        }`}
      />
      {(error ?? syntaxError) && <p className="mt-1 text-xs text-danger">{error ?? syntaxError}</p>}
      {!syntaxError && diff && (diff.absent.length > 0 || diff.extra.length > 0) && (
        <p className="mt-1 text-xs text-warning">
          {diff.absent.length > 0 && <>{m["variables.absent"]({ variables: formatVariables(diff.absent) })} </>}
          {diff.extra.length > 0 && m["variables.extra"]({ variables: formatVariables(diff.extra) })}
        </p>
      )}
    </section>
  );
}

/** Footer hints while a record is open. */
export function RecordHints() {
  return (
    <>
      <Kbd>
        <Kbd.Content>Enter</Kbd.Content>
      </Kbd>{" "}
      {m["record.hint_save"]()} ·{" "}
      <Kbd>
        <Kbd.Content>Shift+Enter</Kbd.Content>
      </Kbd>{" "}
      {m["footer.hint_newline"]()} ·{" "}
      <Kbd>
        <Kbd.Content>Alt+↑↓</Kbd.Content>
      </Kbd>{" "}
      {m["record.hint_step"]()} ·{" "}
      <Kbd>
        <Kbd.Content>Esc</Kbd.Content>
      </Kbd>{" "}
      {m["record.hint_back"]()}
    </>
  );
}
