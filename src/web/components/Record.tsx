import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Dropdown, Kbd, Label, ToggleButton } from "@heroui/react";
import type { Declaration, Entry, MessageDraft } from "../../shared/types.ts";
import type { Issues } from "../../shared/filter.ts";
import { flatten, type Bundle } from "../../shared/message.ts";
import { entryBundle } from "../../shared/revise.ts";
import type { Annotation } from "../../shared/text.ts";
import { useSnippets } from "../api.ts";
import { moveLocale, orderLocales, useStoredFlag, type RecordSort } from "../state.ts";
import { keyVariables, useTestValues } from "../variables.ts";
import { cellDraft, MessageField, replacePlaceholders } from "./MessageField.tsx";
import { JsonSnippet } from "./JsonSnippet.tsx";
import { VariablesPanel } from "./VariablesPanel.tsx";
import { VariationPanel } from "./VariationPanel.tsx";
import { VaryDialog } from "./VaryDialog.tsx";
import { Stepper, type Position } from "./KeyList.tsx";
import { Flag } from "./Flag.tsx";
import { ArrowLeft, ArrowUpDown, Braces, Check, Copy, Grip, Pencil } from "./icons.tsx";
import { describe, getLocale, languageName, m } from "../i18n.ts";

/**
 * One key as a form: a field per language, top to bottom, base language first.
 * Shows the languages the header shows; the hidden ones are listed at the end.
 * The fields are sorted by dragging (or Alt+Shift+↑/↓), or by name from the sort
 * menu, which overrides the dragged order. The order is the record's own (not the
 * table's columns) and stays from one key to the next.
 */
export function Record(props: {
  entry: Entry;
  /** The catalog's revision: what the files hold may differ in each. */
  revision: number;
  /** The key panel is beside the record, with the way to other keys. Without it the record has its own, and back to the table. */
  besidePanel: boolean;
  /** Puts the focus in the first gap when the key opens. */
  autoFocus: boolean;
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
  /** Every language of the project. */
  allLocales: string[];
  baseLocale: string;
  /** Undefined when the key is not among the keys listed. */
  position: Position | undefined;
  /** Saves messages of the key in one or more languages, and optionally its variables. */
  onSaveMessages: (key: string, messages: Record<string, MessageDraft>, declarations?: Declaration[]) => Promise<Entry>;
  /** Leaves the record, for the table or the key panel. */
  onClose: () => void;
  /** Opens the previous (-1) or next (1) key of the table. */
  onStep: (step: -1 | 1) => void;
  onScope: (scope: string) => void;
  onShowLocale: (locale: string) => void;
  /** Opens the dialog to rename the key. */
  onRename: () => void;
}) {
  const { entry, revision, besidePanel, autoFocus, issues, locales, order, onOrder, sort, onSort, baseFirst, onBaseFirst, hiddenLocales, allLocales, baseLocale, position, onSaveMessages, onClose, onStep, onScope, onShowLocale, onRename } = props;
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
    // Dropped where it was: no change, so the sort stays as it is.
    if (next.length === fields.length && next.every((l, i) => l === fields[i])) return;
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

  // The key's variables and their test values, which drive every language's preview.
  const variables = useMemo(() => keyVariables(entry, baseLocale), [entry, baseLocale]);
  const [testValues, setTestValue] = useTestValues(entry.key, variables);
  const variableNames = useMemo(() => variables.map((v) => v.name), [variables]);
  const [varyOpen, setVaryOpen] = useState(false);
  const [showJson, setShowJson] = useStoredFlag("record-json", false);
  const { snippets, error: snippetsError } = useSnippets(entry.key, revision, showJson);

  // The key as last saved, and the saves on their way: a change of every language waits for a text just typed.
  const latest = useRef(entry);
  useEffect(() => void (latest.current = entry), [entry]);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const saveMessages = async (messages: Record<string, MessageDraft>, declarations?: Declaration[]) => {
    const run = onSaveMessages(entry.key, messages, declarations).then((saved) => {
      if (latest.current.key === saved.key) latest.current = saved;
    });
    saving.current = Promise.allSettled([saving.current, run]);
    await run;
  };
  const changeEverywhere = async (change: (bundle: Bundle) => Bundle) => {
    await saving.current;
    // A text that can't be saved would be left behind with the old variables.
    if (formRef.current?.querySelector('textarea[aria-invalid="true"]')) throw new Error(m["create.fix_texts"]());
    const before = entryBundle(latest.current);
    const { declarations, messages } = change(before);
    const changed = Object.entries(messages).filter(([l, d]) => JSON.stringify(d) !== JSON.stringify(before.messages[l]));
    await saveMessages(Object.fromEntries(changed), declarations);
  };

  const formatEverywhere = async (name: string, annotation: Annotation | undefined) => {
    const messages: Record<string, MessageDraft> = {};
    for (const [locale, cell] of Object.entries(entry.cells)) {
      if (!cell.editable) continue;
      const draft = cellDraft(cell);
      const next = { ...draft, variants: draft.variants.map((v) => ({ ...v, text: replacePlaceholders(v.text, name, annotation) })) };
      if (JSON.stringify(next) !== JSON.stringify(draft)) messages[locale] = next;
    }
    if (Object.keys(messages).length) await saveMessages(messages);
  };
  const flattenAll = () => {
    const messages = Object.fromEntries(
      Object.entries(entry.cells)
        .filter(([, c]) => c.editable && c.variants)
        .map(([l, c]) => [l, flatten(cellDraft(c))]),
    );
    if (Object.keys(messages).length) void saveMessages(messages);
  };

  // A new key starts at its first gap, so stepping through "Missing" goes straight to the work.
  useEffect(() => {
    if (!autoFocus) return;
    const gap = fields.find((l) => l !== baseLocale && (issues.missing.includes(l) || issues.empty.includes(l)));
    if (!gap) return;
    // Its first empty case, if it has variants.
    const areas = [...(formRef.current?.querySelectorAll<HTMLTextAreaElement>(`section[data-field="${CSS.escape(gap)}"] textarea`) ?? [])];
    (areas.find((a) => !a.value) ?? areas[0])?.focus();
    // Only when the key changes, not on every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.key]);

  // Alt+↑/↓ step through the keys, Esc goes back to the table or the key panel (a field takes Esc first while it has changes).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // A dialog on top has the keyboard.
      if ((e.target as HTMLElement).closest?.("[role=dialog], [role=alertdialog]")) return;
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
    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
      {/* Labels have no leading (like the breadcrumb), so centring the boxes centres the text. */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-separator bg-background/95 px-4 py-2 backdrop-blur">
        {!besidePanel && (
          <Button size="sm" variant="ghost" onPress={onClose}>
            <ArrowLeft className="size-3.5" />
            <span className="btn-label">{m["record.back"]()}</span>
          </Button>
        )}
        <KeyPath segments={segments} onScope={onScope} />
        <CopyKey entryKey={entry.key} />
        <Button size="sm" variant="ghost" isIconOnly className="size-7 min-w-0" aria-label={m["manage.rename_label"]({ path: entry.key })} onPress={onRename}>
          <Pencil className="size-3.5" />
        </Button>
        {entry.source && <span className="font-mono text-xs text-muted">{entry.source}</span>}
        <div className="ml-auto flex items-center gap-3">
          <ToggleButton size="sm" className="h-7 gap-1.5 text-xs" isSelected={showJson} onChange={setShowJson} aria-label={m["record.json_hint"]()}>
            <Braces className="size-3.5" />
            <span className="btn-label">{m["record.json_label"]()}</span>
          </ToggleButton>
          <SortMenu sort={sort} onSort={onSort} baseFirst={baseFirst} onBaseFirst={onBaseFirst} />
          {!besidePanel && <Stepper position={position} onStep={onStep} />}
        </div>
      </div>

      <div ref={formRef} className="mx-auto flex max-w-4xl flex-col gap-5 px-4 py-6">
        {!besidePanel && !position && <p className="rounded-md bg-surface-secondary px-3 py-2 text-xs text-muted">{m["record.not_in_list"]()}</p>}
        {snippetsError && <p className="text-xs text-danger">{describe(snippetsError)}</p>}
        <VariationPanel entry={entry} baseLocale={baseLocale} variables={variables} testValues={testValues} onChange={changeEverywhere} onVary={() => setVaryOpen(true)} />
        <VariablesPanel entryKey={entry.key} variables={variables} declarations={entry.declarations} values={testValues} onValue={setTestValue} />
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
          <MessageField
            // Keyed by key too, so a draft never carries over to the next key.
            key={`${entry.key}\u0000${locale}`}
            entry={entry}
            locale={locale}
            isBase={locale === baseLocale}
            cell={entry.cells[locale]}
            baseCell={locale === baseLocale ? undefined : base}
            mismatch={issues.mismatch.find((x) => x.locale === locale)}
            problems={issues.problems.find((x) => x.locale === locale)?.problems ?? []}
            locales={allLocales}
            testValues={testValues}
            variables={variableNames}
            onSave={(draft, declarations) => saveMessages({ [locale]: draft }, declarations)}
            onFormatEverywhere={formatEverywhere}
            onVary={() => setVaryOpen(true)}
            onFlatten={flattenAll}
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
          {snippets?.[locale] && <JsonSnippet snippet={snippets[locale]} />}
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
      <VaryDialog
        isOpen={varyOpen}
        onOpenChange={setVaryOpen}
        entry={entry}
        locales={fields}
        variables={variables}
        onApply={saveMessages}
      />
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
      <Button size="sm" variant="ghost" aria-label={m["record.sort_label"]()}>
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

/** Footer hints while a record is open. */
export function RecordHints(props: { besidePanel: boolean }) {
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
      {props.besidePanel ? m["record.hint_panel"]() : m["record.hint_back"]()}
    </>
  );
}
