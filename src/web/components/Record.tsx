import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dropdown, Kbd, Label, Spinner } from "@heroui/react";
import type { Cell, Entry } from "../../shared/types.ts";
import { cellIsEmpty, type Issues } from "../../shared/filter.ts";
import { moveLocale, orderLocales, type RecordSort } from "../state.ts";
import { checkDraft, formatVariables } from "./CellEditor.tsx";
import { MessageText } from "./MessageText.tsx";
import { Flag } from "./Flag.tsx";
import { ArrowLeft, ArrowUpDown, Check, ChevronDown, ChevronUp, Copy, Grip, Lock, Warning } from "./icons.tsx";
import { ApiError, describe, getLocale, languageName, m } from "../i18n.ts";

/**
 * One key as a form: a field per language, top to bottom, base language first.
 * Shows the languages the header shows; the hidden ones are listed at the end.
 * The fields are sorted by dragging (or Alt+Shift+↑/↓), or by name from the sort
 * menu, which overrides the dragged order. The order is the record's own (not the
 * table's columns) and stays from one key to the next.
 */
export function Record(props: {
  entry: Entry;
  issues: Issues;
  locales: string[];
  /** The record's own language order; languages not listed follow, the base language first. */
  order: string[];
  onOrder: (order: string[]) => void;
  sort: RecordSort;
  onSort: (sort: RecordSort) => void;
  baseFirst: boolean;
  onBaseFirst: (baseFirst: boolean) => void;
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
  const { entry, issues, locales, order, onOrder, sort, onSort, baseFirst, onBaseFirst, hiddenLocales, baseLocale, position, onSave, onClose, onStep, onScope, onShowLocale } = props;
  const formRef = useRef<HTMLDivElement>(null);
  const base = entry.cells[baseLocale];
  const segments = entry.key.split(".");
  // Until dragged, the base language comes first and the rest follow the table.
  const custom = orderLocales([baseLocale, ...locales.filter((l) => l !== baseLocale)], order);
  const byName = (a: string, b: string) => languageName(a).localeCompare(languageName(b), getLocale());
  const sorted = sort === "custom" ? custom : [...locales].sort((a, b) => (sort === "asc" ? byName(a, b) : byName(b, a)));
  const fields = baseFirst ? [baseLocale, ...sorted.filter((l) => l !== baseLocale)] : sorted;
  /** The base language can't be moved while it is kept first. */
  const pinned = (locale: string) => baseFirst && locale === baseLocale;
  const reorder = (next: string[]) => {
    // Hidden languages keep their place in the saved order.
    onOrder([...next, ...order.filter((l) => !next.includes(l))]);
    const focused = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => focused?.isConnected && document.activeElement !== focused && focused.focus());
  };
  const canMove = (locale: string, step: -1 | 1) => {
    const at = fields.indexOf(locale) + step;
    return !pinned(locale) && at >= 0 && at < fields.length && !pinned(fields[at]!);
  };
  /** Moves a field one place up (-1) or down (1), keeping the focus where it was. */
  const move = (locale: string, step: -1 | 1) => {
    if (!canMove(locale, step)) return;
    const target = fields[fields.indexOf(locale) + step]!;
    reorder(moveLocale(fields, locale, target, step === 1));
  };
  // Dragging a field by its handle: the field being dragged, and where it would land.
  const [dragged, setDragged] = useState<string>();
  const [dropAt, setDropAt] = useState<{ locale: string; after: boolean }>();
  const canStep = (step: -1 | 1) => position !== undefined && position.index + step >= 0 && position.index + step < position.total;

  // A new key starts at its first gap, so stepping through "Missing" goes straight to the work.
  useEffect(() => {
    const gap = fields.find((l) => l !== baseLocale && (issues.missing.includes(l) || issues.empty.includes(l)));
    if (!gap) return;
    formRef.current?.querySelector<HTMLTextAreaElement>(`textarea[data-locale="${CSS.escape(gap)}"]`)?.focus();
    // Only when the key changes, not on every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key]);

  // Alt+↑/↓ step through the keys, Esc goes back to the table (a field takes Esc first while it has changes).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.altKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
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
      {/* Labels have no leading (like the breadcrumb), so centring the boxes centres the text. */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-separator bg-background/95 px-4 py-2 backdrop-blur">
        <Button size="sm" variant="ghost" onPress={onClose}>
          <ArrowLeft className="size-3.5" />
          <span className="btn-label">{m["record.back"]()}</span>
        </Button>
        <KeyPath segments={segments} onScope={onScope} />
        <CopyKey entryKey={entry.key} />
        {entry.source && <span className="font-mono text-xs text-muted">{entry.source}</span>}
        <div className="ml-auto flex items-center gap-1">
          <SortMenu sort={sort} onSort={onSort} baseFirst={baseFirst} onBaseFirst={onBaseFirst} />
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
        {fields.map((locale) => (
          <div
            key={locale}
            className={`relative transition-opacity ${dragged === locale ? "opacity-40" : ""}`}
            onDragOver={(e) => {
              if (!dragged) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              const box = e.currentTarget.getBoundingClientRect();
              // Nothing lands above a pinned base language.
              const after = pinned(locale) || e.clientY > box.top + box.height / 2;
              if (dropAt?.locale !== locale || dropAt.after !== after) setDropAt({ locale, after });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragged && dropAt) reorder(moveLocale(fields, dragged, dropAt.locale, dropAt.after));
              setDragged(undefined);
              setDropAt(undefined);
            }}
          >
            {dragged && dragged !== locale && dropAt?.locale === locale && (
              <div className={`pointer-events-none absolute inset-x-0 h-0.5 rounded bg-accent ${dropAt.after ? "-bottom-3" : "-top-3"}`} />
            )}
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
            onMove={(step) => move(locale, step)}
            canMove={(step) => canMove(locale, step)}
            handle={
              pinned(locale) ? undefined : <span
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", locale);
                  const field = e.currentTarget.closest("section");
                  if (field) e.dataTransfer.setDragImage(field, 16, 12);
                  setDragged(locale);
                }}
                onDragEnd={() => {
                  setDragged(undefined);
                  setDropAt(undefined);
                }}
                title={m["record.drag"]()}
                aria-hidden
                className="-ml-1 cursor-grab rounded p-0.5 text-muted/60 hover:bg-default hover:text-foreground active:cursor-grabbing"
              >
                <Grip className="size-3.5" />
              </span>
            }
          />
          </div>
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

/** Sorts the record's languages: its own dragged order, or by name; and whether the base language stays first. */
function SortMenu(props: { sort: RecordSort; onSort: (sort: RecordSort) => void; baseFirst: boolean; onBaseFirst: (baseFirst: boolean) => void }) {
  const { sort, onSort, baseFirst, onBaseFirst } = props;
  const labels: Record<RecordSort, string> = {
    custom: m["record.sort_custom"](),
    asc: m["record.sort_asc"](),
    desc: m["record.sort_desc"](),
  };
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" aria-label={m["record.sort_label"]()} className="mr-2">
        <ArrowUpDown className="size-3.5" />
        <span className="btn-label">{labels[sort]}</span>
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu aria-label={m["record.sort_label"]()}>
          <Dropdown.Section
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[sort]}
            onSelectionChange={(keys) => {
              const [first] = [...keys];
              if (first) onSort(first as RecordSort);
            }}
          >
            {(["custom", "asc", "desc"] as const).map((id) => (
              <Dropdown.Item key={id} id={id} textValue={labels[id]}>
                <Label>{labels[id]}</Label>
                {sort === id && <Check className="ml-auto size-3.5" />}
              </Dropdown.Item>
            ))}
          </Dropdown.Section>
          <Dropdown.Section
            selectionMode="multiple"
            selectedKeys={baseFirst ? ["base"] : []}
            onSelectionChange={(keys) => onBaseFirst(keys === "all" || keys.has("base"))}
            className="border-t border-separator"
          >
            <Dropdown.Item id="base" textValue={m["record.sort_base_first"]()}>
              <Label>{m["record.sort_base_first"]()}</Label>
              {baseFirst && <Check className="ml-auto size-3.5" />}
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

function KeyPath(props: { segments: string[]; onScope: (scope: string) => void }) {
  const { segments, onScope } = props;
  return (
    <h1 className="flex min-w-0 flex-wrap items-baseline font-mono text-sm leading-none">
      {segments.map((segment, i) => {
        const last = i === segments.length - 1;
        const path = segments.slice(0, i + 1).join(".");
        return (
          <span key={path} className="flex items-baseline">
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
  onMove: (step: -1 | 1) => void;
  canMove: (step: -1 | 1) => boolean;
  /** Drag handle, shown before the flag; undefined for the pinned base language. */
  handle: ReactNode;
}) {
  const { entryKey, locale, isBase, cell, baseCell, mismatch, onSave, onNext, onMove, canMove, handle } = props;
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
      <section className="group">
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
    <section className="group">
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
            void commit().then((ok) => ok && onNext());
          }
        }}
        className={`block w-full resize-none rounded-md border bg-field px-3 py-2 text-sm leading-relaxed text-field-foreground shadow-sm outline-none placeholder:text-muted/50 focus:border-field-border-focus focus:ring-2 focus:ring-focus/30 ${
          status === "missing" && !dirty ? "border-danger/40" : status === "empty" && !dirty ? "border-warning/50" : "border-field-border"
        }`}
      />
      {(error ?? syntaxError) && <p className="mt-1 text-xs text-danger">{error ?? syntaxError}</p>}
      {!syntaxError && draft && diff && (diff.absent.length > 0 || diff.extra.length > 0) && (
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
        <Kbd.Content>Alt+Shift+↑↓</Kbd.Content>
      </Kbd>{" "}
      {m["record.hint_move"]()} ·{" "}
      <Kbd>
        <Kbd.Content>Esc</Kbd.Content>
      </Kbd>{" "}
      {m["record.hint_back"]()}
    </>
  );
}
