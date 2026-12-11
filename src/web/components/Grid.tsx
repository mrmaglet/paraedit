import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DOMAttributes, type KeyboardEvent, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Button, Dropdown, Label } from "@heroui/react";
import type { Cell, Declaration, Entry, MessageDraft } from "../../shared/types.ts";
import { cellIsEmpty, lastSegment, parentOf, type Issues, type Sort, type SortColumn } from "../../shared/filter.ts";
import { skeletonFor, type MessageProblem } from "../../shared/message.ts";
import { CellEditor, formatVariables, type EditorExit } from "./CellEditor.tsx";
import { m } from "../i18n.ts";
import { MessageText } from "./MessageText.tsx";
import { MatchLabel, problemText } from "./Variants.tsx";
import { cellDraft } from "./MessageField.tsx";
import { Check, Lock, Search, Warning } from "./icons.tsx";
import { AddAtKeyMenu, AddInButton, CopyKeyButton, useKeyMenu } from "./KeyActions.tsx";
import { Flag } from "./Flag.tsx";

const WIDTH_MIN = 120;
const WIDTH_STEP = 16;
const WIDTHS_KEY = "paraglide-editor.column-widths";

/** Column widths in px by column ("key" or a locale), kept in this browser's localStorage. Columns without one use the default share. */
function useColumnWidths(): [Record<string, number>, (column: string, width: number | undefined) => void] {
  const [widths, setWidths] = useState<Record<string, number>>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
      if (typeof parsed !== "object" || parsed === null) return {};
      return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] >= WIDTH_MIN));
    } catch {
      return {};
    }
  });
  const set = useCallback((column: string, width: number | undefined) => {
    setWidths((current) => {
      const next = { ...current };
      if (width === undefined) delete next[column];
      else next[column] = Math.max(WIDTH_MIN, Math.round(width));
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [widths, set];
}

/** Draggable divider on the right edge of a column header. Double click (or Home) restores the default width. */
function ColumnResizer(props: { label: string; onResize: (width: number | undefined) => void }) {
  const { label, onResize } = props;
  const start = useRef<{ x: number; w: number }>(undefined);
  const headerWidth = (el: HTMLElement) => el.parentElement?.getBoundingClientRect().width ?? WIDTH_MIN;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      draggable={false}
      className="group absolute inset-y-0 -right-1 z-30 w-2 cursor-col-resize touch-none select-none outline-none"
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: headerWidth(e.currentTarget) };
      }}
      onPointerMove={(e) => start.current && onResize(start.current.w + e.clientX - start.current.x)}
      onPointerUp={() => (start.current = undefined)}
      onPointerCancel={() => (start.current = undefined)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={() => onResize(undefined)}
      onKeyDown={(e) => {
        const w = headerWidth(e.currentTarget);
        if (e.key === "ArrowLeft") onResize(w - WIDTH_STEP);
        else if (e.key === "ArrowRight") onResize(w + WIDTH_STEP);
        else if (e.key === "Home") onResize(undefined);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <span className="absolute inset-y-1 left-1/2 w-px -translate-x-1/2 bg-separator transition-colors group-hover:bg-accent group-focus-visible:bg-accent" />
    </div>
  );
}

export type GridRow =
  | { type: "group"; path: string }
  | { type: "entry"; entry: Entry; issues: Issues };

/** A cell; `variant` is the case being edited in a message with variants. */
type Pos = { key: string; locale: string; variant?: number };

/** A cell's message as the grid edits it: its own, or for a missing translation of a message with variants, the base language's cases. */
function editableDraft(entry: Entry, locale: string, baseLocale: string): MessageDraft | undefined {
  const cell = entry.cells[locale];
  if (cell) return cell.variants ? cellDraft(cell) : undefined;
  const base = entry.cells[baseLocale];
  return base?.variants ? skeletonFor(cellDraft(base), entry.declarations, locale) : undefined;
}

/** The base language's text for the same case, or its fallback's. */
function basePlaceholder(base: Cell | undefined, match: Record<string, string>): string | undefined {
  if (!base?.variants) return base?.text || undefined;
  const same = base.variants.find((v) => Object.entries(match).every(([s, value]) => (v.match[s] ?? "*") === value));
  return (same ?? base.variants.find((v) => Object.values(v.match).every((x) => x === "*" || x === "other")))?.text || undefined;
}

/** The key's input variables that some language reads, offered when typing `{`. */
function entryVariables(entry: Entry): string[] {
  const names = new Set<string>();
  for (const cell of Object.values(entry.cells)) cell.variables.forEach((v) => names.add(v));
  return [...names];
}

export function Grid(props: {
  rows: GridRow[];
  locales: string[];
  baseLocale: string;
  scope: string;
  onScope: (scope: string) => void;
  onSave: (key: string, locale: string, text: string) => Promise<void>;
  /** Saves a whole message (with its variants) in one language. */
  onSaveMessages: (key: string, messages: Record<string, MessageDraft>) => Promise<unknown>;
  /** Undefined: key order, grouped by namespace. */
  sort: Sort | undefined;
  onSort: (column: SortColumn) => void;
  groupSort: "asc" | "desc";
  onGroupSort: () => void;
  /** Filters typed in the group header rows: by namespace path, then by column, then by column ("key" or a locale). */
  groupFilters: Record<string, Record<string, string>>;
  onGroupFilter: (path: string, column: string, value: string) => void;
  /** Whether group rows show their filter fields (one that holds a filter always shows). */
  groupFilterFields: boolean;
  /** The filter row under the column headers, by column ("key" or a locale); applies to all rows. */
  columnFilters: Record<string, string>;
  onColumnFilter: (column: string, value: string) => void;
  /** Moves a language column to just before (or after) another. */
  onMoveLocale: (locale: string, target: string, after: boolean) => void;
  /** Opens a key as a record (click on its name, or Alt+Enter on one of its cells). */
  onOpen: (key: string) => void;
  /** Key whose row is scrolled to and focused on mount, e.g. the record just closed. */
  initialKey?: string;
  /** Starts a new key below a path: a folder, or a key that gets a level of its own. */
  onAdd: (path: string) => void;
  /** A key to scroll to and focus as soon as it is among the rows, e.g. one just created. */
  revealKey: string | undefined;
  onRevealed: () => void;
}) {
  const { rows, locales, baseLocale, scope, onScope, onSave, onSaveMessages, sort, onSort, groupSort, onGroupSort, groupFilters, onGroupFilter, groupFilterFields, columnFilters, onColumnFilter, onMoveLocale, onOpen, initialKey, onAdd, revealKey, onRevealed } = props;
  const keyMenu = useKeyMenu();
  const [widths, setWidth] = useColumnWidths();
  // Column drag: the locale being dragged, and where it would land.
  const [dragged, setDragged] = useState<string>();
  const [dropAt, setDropAt] = useState<{ locale: string; after: boolean }>();
  // Without group rows the key column shows whole key paths.
  const flat = !rows.some((r) => r.type === "group");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Pos>();
  const [editing, setEditing] = useState<Pos>();
  /** The key just revealed, whose row lights up for a moment. */
  const [fresh, setFresh] = useState<string>();

  const entryIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.type === "entry" && map.set(row.entry.key, i));
    return map;
  }, [rows]);
  const editingIndex = editing ? entryIndex.get(editing.key) : undefined;
  const groupIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.type === "group" && map.set(row.path, i));
    return map;
  }, [rows]);
  // The group filter being typed in; its row is never unmounted, like the cell being edited.
  const [filtering, setFiltering] = useState<string>();
  const filteringIndex = filtering !== undefined ? groupIndex.get(filtering) : undefined;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i]?.type === "group" ? 34 : 52),
    overscan: 12,
    getItemKey: (i) => {
      const row = rows[i]!;
      return row.type === "group" ? `g:${row.path}` : row.entry.key;
    },
    // Never unmount the row being edited, so a draft survives scrolling.
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      for (const keep of [editingIndex, filteringIndex]) {
        if (keep !== undefined && !indexes.includes(keep)) indexes.push(keep);
      }
      return indexes.sort((a, b) => a - b);
    },
  });

  const focusCell = useCallback(
    (pos: Pos) => {
      setActive(pos);
      const index = entryIndex.get(pos.key);
      if (index !== undefined) virtualizer.scrollToIndex(index, { align: "auto" });
      requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector<HTMLElement>(`[data-key="${CSS.escape(pos.key)}"][data-locale="${CSS.escape(pos.locale)}"]`)
          ?.focus();
      });
    },
    [entryIndex, virtualizer],
  );

  /** Focuses a field of the filter row under the column headers. */
  const focusColumnFilter = useCallback((column: string) => {
    scrollRef.current?.querySelector<HTMLInputElement>(`[data-column-filter="${CSS.escape(column)}"]`)?.focus();
  }, []);

  /**
   * "f" on a cell: focuses that column's filter in the header of the key's group,
   * or in the filter row when there are no group rows or their fields are hidden.
   */
  const focusGroupFilter = useCallback(
    (key: string, column: string) => {
      const path = parentOf(key);
      const shown = groupFilterFields || !!groupFilters[path]?.[column];
      if (flat || !shown) return focusColumnFilter(column);
      const index = groupIndex.get(path);
      if (index === undefined) return;
      virtualizer.scrollToIndex(index, { align: "auto" });
      requestAnimationFrame(() => {
        scrollRef.current
          ?.querySelector<HTMLInputElement>(`[data-group-filter="${CSS.escape(path)}"][data-column="${CSS.escape(column)}"]`)
          ?.focus();
      });
    },
    [groupIndex, virtualizer, flat, groupFilterFields, groupFilters, focusColumnFilter],
  );

  /** Leaves a field of the filter row: Enter/↓ to the first row, Esc back to the last active cell. */
  const leaveColumnFilter = useCallback(
    (column: string, to: "first" | "back") => {
      const locale = locales.includes(column) ? column : active && locales.includes(active.locale) ? active.locale : locales[0]!;
      const first = rows.find((r) => r.type === "entry");
      if (to === "first" && first?.type === "entry") return focusCell({ key: first.entry.key, locale });
      if (to === "back" && active && entryIndex.has(active.key)) return focusCell(active);
    },
    [rows, active, locales, entryIndex, focusCell],
  );

  /** Leaves a group filter: Enter/↓ to the group's first row, Esc back to the last active cell. */
  const leaveGroupFilter = useCallback(
    (path: string, column: string, to: "first" | "back") => {
      const start = groupIndex.get(path);
      const first = start === undefined ? undefined : rows[start + 1];
      const locale = locales.includes(column) ? column : active && locales.includes(active.locale) ? active.locale : locales[0]!;
      if (to === "first" && first?.type === "entry") return focusCell({ key: first.entry.key, locale });
      if (to === "back" && active && entryIndex.has(active.key)) return focusCell(active);
    },
    [groupIndex, rows, active, locales, entryIndex, focusCell],
  );

  /** Moves from a cell to its neighbour; skips group rows; returns undefined at the edges. */
  const neighbour = useCallback(
    (pos: Pos, dir: EditorExit): Pos | undefined => {
      const col = locales.indexOf(pos.locale);
      if (dir === "left") return col > 0 ? { key: pos.key, locale: locales[col - 1]! } : undefined;
      if (dir === "right") return col < locales.length - 1 ? { key: pos.key, locale: locales[col + 1]! } : undefined;
      if (dir === "stay") return pos;
      if (dir === "next" || dir === "prev") {
        // Tab: along the row; past its end, the first cell of the next row (or the last of the previous).
        const forward = dir === "next";
        if (forward ? col < locales.length - 1 : col > 0) return { key: pos.key, locale: locales[col + (forward ? 1 : -1)]! };
        const step = forward ? 1 : -1;
        for (let i = (entryIndex.get(pos.key) ?? 0) + step; i >= 0 && i < rows.length; i += step) {
          const row = rows[i]!;
          if (row.type === "entry") return { key: row.entry.key, locale: locales[forward ? 0 : locales.length - 1]! };
        }
        return undefined;
      }
      const step = dir === "down" ? 1 : -1;
      // Within a message with variants: its next or previous case first.
      if (pos.variant !== undefined) {
        const row = rows[entryIndex.get(pos.key) ?? -1];
        const count = row?.type === "entry" ? (editableDraft(row.entry, pos.locale, baseLocale)?.variants.length ?? 0) : 0;
        const next = pos.variant + step;
        if (next >= 0 && next < count) return { ...pos, variant: next };
      }
      for (let i = (entryIndex.get(pos.key) ?? 0) + step; i >= 0 && i < rows.length; i += step) {
        const row = rows[i]!;
        if (row.type === "entry") return { key: row.entry.key, locale: pos.locale };
      }
      return undefined;
    },
    [entryIndex, locales, rows, baseLocale],
  );

  // Back from a record: land on its row.
  useEffect(() => {
    if (initialKey && entryIndex.has(initialKey)) focusCell({ key: initialKey, locale: locales[0]! });
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!revealKey || !entryIndex.has(revealKey)) return;
    focusCell({ key: revealKey, locale: locales[0]! });
    setFresh(revealKey);
    onRevealed();
  }, [revealKey, entryIndex, focusCell, locales, onRevealed]);

  // Drop the active/editing cell if it is filtered away.
  useEffect(() => {
    if (active && !entryIndex.has(active.key)) setActive(undefined);
    if (editing && !entryIndex.has(editing.key)) setEditing(undefined);
  }, [active, editing, entryIndex]);

  const firstEntry = rows.find((r) => r.type === "entry");
  const tabStop: Pos | undefined =
    active && entryIndex.has(active.key) && locales.includes(active.locale)
      ? active
      : firstEntry?.type === "entry"
        ? { key: firstEntry.entry.key, locale: locales[0]! }
        : undefined;

  const columns = [
    widths.key ? `${widths.key}px` : "minmax(200px, 0.8fr)",
    ...locales.map((locale) => (widths[locale] ? `${widths[locale]}px` : "minmax(240px, 1fr)")),
  ].join(" ");
  const gridStyle: CSSProperties = { gridTemplateColumns: columns };

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" role="grid" aria-rowcount={rows.length + 2}>
      <div className="min-w-fit">
        <div className="sticky top-0 z-20 border-b border-separator bg-background-secondary/95 text-xs font-medium text-muted backdrop-blur">
        <div role="row" className="grid" style={gridStyle}>
          {flat ? (
            <SortHeader column="key" label={m["grid.full_key"]()} sort={sort ?? { column: "key", dir: "asc" }} onSort={onSort} onResize={(w) => setWidth("key", w)}>
              {m["grid.full_key"]()}
            </SortHeader>
          ) : (
            // Grouped, the key column sorts two things: the groups, and the keys inside each group.
            <div role="columnheader" className="relative flex min-w-0 items-stretch">
              <SortButton label={m["grid.group_column"]()} dir={groupSort} onPress={onGroupSort} className="pr-1.5">
                {m["grid.group_column"]()}
              </SortButton>
              <span className="self-center text-muted/50" aria-hidden>
                /
              </span>
              <SortButton
                label={m["grid.key_column"]()}
                dir={sort === undefined ? "asc" : sort.column === "key" ? sort.dir : undefined}
                onPress={() => onSort("key")}
                className="flex-1 pl-1.5"
              >
                {m["grid.key_column"]()}
              </SortButton>
              <ColumnResizer label={m["grid.resize_column"]()} onResize={(w) => setWidth("key", w)} />
            </div>
          )}
          {locales.map((locale, i) => (
            <SortHeader
              key={locale}
              column={`locale:${locale}`}
              label={locale}
              sort={sort}
              onSort={onSort}
              onResize={(w) => setWidth(locale, w)}
              draggable={locales.length > 1}
              dragging={dragged === locale}
              dropSide={dragged && dragged !== locale && dropAt?.locale === locale ? (dropAt.after ? "after" : "before") : undefined}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", locale);
                setDragged(locale);
              }}
              onDragOver={(e) => {
                if (!dragged) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const box = e.currentTarget.getBoundingClientRect();
                const after = e.clientX > box.left + box.width / 2;
                if (dropAt?.locale !== locale || dropAt.after !== after) setDropAt({ locale, after });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged && dropAt) onMoveLocale(dragged, dropAt.locale, dropAt.after);
                setDragged(undefined);
                setDropAt(undefined);
              }}
              onDragEnd={() => {
                setDragged(undefined);
                setDropAt(undefined);
              }}
              onMove={(step) => {
                const target = locales[i + step];
                if (target) onMoveLocale(locale, target, step > 0);
              }}
            >
              <Flag locale={locale} className="mr-1.5" />
              <span className="font-mono text-foreground">{locale}</span>
              {locale === baseLocale && <span className="ml-1.5 text-muted">{m["grid.base"]()}</span>}
            </SortHeader>
          ))}
        </div>
        {/* The filter row: one field per column, over all rows. */}
        <div role="row" className="grid pb-1.5" style={gridStyle}>
          {["key", ...locales].map((column) => {
            const label = column === "key" ? (flat ? m["grid.full_key"]() : m["grid.key_column"]()) : column;
            return (
              <div key={column} role="gridcell" className={column === "key" ? "min-w-0 pr-1.5 pl-3" : "min-w-0 px-1.5"}>
                <FilterField
                  column={column}
                  value={columnFilters[column] ?? ""}
                  label={m["grid.column_filter_label"]({ column: label })}
                  onChange={(value) => onColumnFilter(column, value)}
                  onLeave={(to) => leaveColumnFilter(column, to)}
                />
              </div>
            );
          })}
        </div>
        </div>

        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index]!;
            const style: CSSProperties = { transform: `translateY(${item.start}px)` };
            if (row.type === "group") {
              return (
                <div
                  key={item.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  role="row"
                  className="absolute inset-x-0 top-0"
                  style={style}
                  onContextMenu={keyMenu({ kind: "folder", path: row.path })}
                >
                  <GroupHeader
                    path={row.path}
                    scope={scope}
                    onScope={onScope}
                    onAdd={onAdd}
                    locales={locales}
                    gridStyle={gridStyle}
                    filters={groupFilters[row.path] ?? {}}
                    fields={groupFilterFields}
                    onFilter={(column, value) => onGroupFilter(row.path, column, value)}
                    onFocusChange={(focused) => setFiltering((current) => (focused ? row.path : current === row.path ? undefined : current))}
                    onLeave={(column, to) => leaveGroupFilter(row.path, column, to)}
                  />
                </div>
              );
            }
            const { entry, issues } = row;
            const base = entry.cells[baseLocale];
            return (
              <div
                key={item.key}
                ref={virtualizer.measureElement}
                data-index={item.index}
                role="row"
                className={`absolute inset-x-0 top-0 grid border-b border-separator hover:bg-surface-secondary/40 ${fresh === entry.key ? "row-fresh" : ""}`}
                onAnimationEnd={(e) => e.animationName === "row-fresh" && setFresh(undefined)}
                onContextMenu={keyMenu({ kind: "key", path: entry.key })}
                style={{ ...style, ...gridStyle }}
              >
                <KeyCell entryKey={entry.key} full={flat} source={entry.source} onOpen={() => onOpen(entry.key)} onAdd={onAdd} />
                {locales.map((locale) => {
                  const pos: Pos = { key: entry.key, locale };
                  const isEditing = editing?.key === entry.key && editing.locale === locale;
                  const cell = entry.cells[locale];
                  const mismatch = issues.mismatch.find((m) => m.locale === locale);
                  const problems = issues.problems.find((p) => p.locale === locale)?.problems ?? [];
                  const variants = editableDraft(entry, locale, baseLocale);
                  const close = (exit: EditorExit) => {
                    const at = editing ?? pos;
                    setEditing((current) => (current?.key === at.key && current.locale === at.locale && current.variant === at.variant ? undefined : current));
                    const next = neighbour(at, exit) ?? at;
                    focusCell(next);
                    if (exit === "stay" || next === at) return;
                    const nextEntry = rowsEntry(rows, entryIndex, next.key);
                    if (!nextEntry || nextEntry.cells[next.locale]?.editable === false) return;
                    // Into a message with variants: its first case (or, going up, the last).
                    const draft = editableDraft(nextEntry, next.locale, baseLocale);
                    const variant = draft ? (next.variant ?? (exit === "up" ? draft.variants.length - 1 : 0)) : undefined;
                    setEditing({ key: next.key, locale: next.locale, ...(variant !== undefined ? { variant } : {}) });
                  };
                  return (
                    <div key={locale} role="gridcell" className="min-w-0 px-1.5 py-1.5">
                      {isEditing && variants && editing.variant !== undefined && variants.variants[editing.variant] ? (
                        <VariantsEditor
                          entry={entry}
                          locale={locale}
                          draft={variants}
                          index={editing.variant}
                          declarations={entry.declarations}
                          variables={entryVariables(entry)}
                          placeholder={basePlaceholder(base, variants.variants[editing.variant]!.match)}
                          onSave={async (draft) => void (await onSaveMessages(entry.key, { [locale]: draft }))}
                          onClose={close}
                        />
                      ) : isEditing && !variants ? (
                        <CellEditor
                          label={`${entry.key} (${locale})`}
                          initial={cell?.text ?? ""}
                          baseVariables={locale === baseLocale || !base || cellIsEmpty(base) ? undefined : base.variables}
                          variables={entryVariables(entry)}
                          placeholder={base && !base.variants && locale !== baseLocale ? base.text : undefined}
                          onSave={(text) => onSave(entry.key, locale, text)}
                          onClose={close}
                        />
                      ) : (
                        <CellView
                          pos={pos}
                          cell={cell}
                          declarations={entry.declarations}
                          baseVariables={locale === baseLocale ? undefined : base?.variables}
                          mismatch={mismatch}
                          problems={problems}
                          tabbable={tabStop?.key === entry.key && tabStop.locale === locale}
                          onFocus={() => setActive(pos)}
                          onEdit={(variant) => {
                            if (cell?.editable === false) return;
                            setActive(pos);
                            setEditing(variants ? { ...pos, variant: variant ?? 0 } : pos);
                          }}
                          onMove={(dir) => {
                            const next = neighbour(pos, dir);
                            if (next) focusCell(next);
                            return !!next;
                          }}
                          onFilterGroup={() => focusGroupFilter(entry.key, locale)}
                          onOpen={() => onOpen(entry.key)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function rowsEntry(rows: GridRow[], index: Map<string, number>, key: string): Entry | undefined {
  const row = rows[index.get(key) ?? -1];
  return row?.type === "entry" ? row.entry : undefined;
}

function GroupHeader(props: {
  path: string;
  scope: string;
  onScope: (scope: string) => void;
  onAdd: (path: string) => void;
  locales: string[];
  gridStyle: CSSProperties;
  /** By column: "key" or a locale. */
  filters: Record<string, string>;
  /** Shows the filter fields; when false, only those that hold a filter. */
  fields: boolean;
  onFilter: (column: string, value: string) => void;
  onFocusChange: (focused: boolean) => void;
  onLeave: (column: string, to: "first" | "back") => void;
}) {
  const { path, scope, onScope, onAdd, locales, gridStyle, filters, fields, onFilter, onFocusChange, onLeave } = props;
  const segments = path ? path.split(".") : [];
  const name = path || m["grid.root_level"]();
  const filter = (column: string, label: string, wide: boolean) =>
    (fields || filters[column]) && (
    <ColumnFilter
      path={path}
      column={column}
      value={filters[column] ?? ""}
      label={m["grid.group_filter_label"]({ column: label, path: name })}
      wide={wide}
      onChange={(value) => onFilter(column, value)}
      onFocusChange={onFocusChange}
      onLeave={(to) => onLeave(column, to)}
    />
  );
  return (
    <div className="group/header grid border-b border-separator bg-surface-secondary text-xs" style={gridStyle}>
      <div role="rowheader" className="flex min-w-0 items-center gap-1 py-1 pr-1.5 pl-3">
        <div className="flex min-w-0 shrink items-center gap-1 overflow-hidden whitespace-nowrap">
          {segments.length === 0 ? (
            <span className="text-muted">{m["grid.root_level"]()}</span>
          ) : (
            segments.map((segment, i) => {
              const target = segments.slice(0, i + 1).join(".");
              return (
                <span key={target} className="flex items-center gap-1">
                  {i > 0 && <span className="text-muted">.</span>}
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={target === scope}
                    onClick={() => onScope(target)}
                    className="rounded px-0.5 font-mono font-medium text-foreground enabled:hover:bg-default enabled:hover:text-accent disabled:text-muted"
                    title={m["grid.show_only"]({ path: target })}
                  >
                    {segment}
                  </button>
                </span>
              );
            })
          )}
        </div>
        {/* The key filter follows the group's name directly. */}
        <div className="ml-1 flex">{filter("key", m["grid.key_column"](), false)}</div>
        {/* At the edge, clear of the filter that unfolds. Always have their place, and never set the row's height: nothing moves when they show. */}
        <div className="invisible -my-1 ml-auto flex shrink-0 items-center group-hover/header:visible focus-within:visible pointer-coarse:visible">
          {path && <CopyKeyButton path={path} className="size-6 hover:bg-default" />}
          <AddInButton path={path} onAdd={onAdd} className="size-6 hover:bg-default" />
        </div>
      </div>
      {locales.map((locale) => (
        <div key={locale} role="gridcell" className="flex min-w-0 items-center gap-2 px-1.5 py-1">
          {filter(locale, locale, true)}
        </div>
      ))}
    </div>
  );
}

/** A field of the filter row under the column headers: always open, compact. */
export function FilterField(props: {
  column: string;
  value: string;
  label: string;
  onChange: (value: string) => void;
  onLeave: (to: "first" | "back") => void;
}) {
  const { column, value, label, onChange, onLeave } = props;
  return (
    <div className="relative flex items-center">
      <Search className={`pointer-events-none absolute left-2 size-3.5 ${value ? "text-accent" : "text-muted/60"}`} />
      <input
        type="search"
        data-column-filter={column}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            if (value) onChange("");
            else onLeave("back");
          } else if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            onLeave("first");
          }
        }}
        placeholder={m["grid.group_filter_placeholder"]()}
        aria-label={label}
        title={label}
        spellCheck={false}
        autoComplete="off"
        className={`h-7 w-full rounded-md border pr-6 pl-7 font-mono text-xs font-normal text-foreground outline-none placeholder:font-sans placeholder:text-muted/60 focus:border-focus focus:bg-background [&::-webkit-search-cancel-button]:hidden ${
          value ? "border-accent bg-background" : "border-separator bg-background/60 hover:bg-background"
        }`}
      />
      {value && (
        <button
          type="button"
          tabIndex={-1}
          onClick={() => onChange("")}
          aria-label={m["grid.clear_filter"]({ column: label })}
          className="absolute right-1 rounded px-1 text-muted hover:text-foreground"
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * A filter in a group row: a magnifier that opens into a field on hover or
 * focus, and stays open while it holds a filter.
 */
function ColumnFilter(props: {
  path: string;
  column: string;
  value: string;
  label: string;
  /** Opens to the cell's width (language columns), not a fixed one. */
  wide: boolean;
  onChange: (value: string) => void;
  onFocusChange: (focused: boolean) => void;
  onLeave: (to: "first" | "back") => void;
}) {
  const { path, column, value, label, wide, onChange, onFocusChange, onLeave } = props;
  // Spelled out in full so Tailwind finds the classes. The wrapper is as wide
  // as the field, so the clear button sits inside the field, not at the cell's edge.
  const open = wide ? "w-56" : "w-40";
  const opens = wide ? "hover:w-56 focus:w-56" : "hover:w-40 focus:w-40";
  return (
    <div className={`relative flex items-center ${wide ? "min-w-0" : "shrink-0"}`}>
      <Search
        className={`pointer-events-none absolute left-1.5 size-3.5 ${value ? "text-accent" : "text-muted/70"}`}
      />
      <input
        type="search"
        data-group-filter={path}
        data-column={column}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            if (value) onChange("");
            else onLeave("back");
          } else if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            onLeave("first");
          }
        }}
        placeholder={m["grid.group_filter_placeholder"]()}
        aria-label={label}
        title={label}
        spellCheck={false}
        autoComplete="off"
        className={`h-6 max-w-full rounded-md border pl-6 font-mono text-xs outline-none transition-[width,background-color,border-color] duration-150 placeholder:font-sans focus:border-focus focus:bg-background [&::-webkit-search-cancel-button]:hidden ${
          value
            ? `${open} border-accent bg-background pr-6`
            : `w-6 cursor-pointer border-transparent bg-transparent pr-1 placeholder:text-transparent ${opens} hover:border-separator hover:bg-background hover:placeholder:text-muted/60 focus:cursor-text focus:placeholder:text-muted/60`
        }`}
      />
      {value && (
        <button
          type="button"
          tabIndex={-1}
          onClick={() => onChange("")}
          aria-label={m["grid.clear_filter"]({ column: label })}
          className="absolute right-1 rounded px-1 text-muted hover:text-foreground"
        >
          ×
        </button>
      )}
    </div>
  );
}

type DragHandlers = Pick<DOMAttributes<HTMLDivElement>, "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd">;

function SortHeader(
  props: {
    column: SortColumn;
    label: string;
    sort: Sort | undefined;
    onSort: (column: SortColumn) => void;
    children: ReactNode;
    /** Language columns can be dragged to a new place. */
    draggable?: boolean;
    dragging?: boolean;
    /** Where a dragged column would land, relative to this one. */
    dropSide?: "before" | "after";
    /** Alt+← / Alt+→ on the header: the keyboard way to move the column. */
    onMove?: (step: -1 | 1) => void;
    onResize: (width: number | undefined) => void;
  } & DragHandlers,
) {
  const { column, label, sort, onSort, children, draggable, dragging, dropSide, onMove, onResize, onDragStart, onDragOver, onDrop, onDragEnd } = props;
  const dir = sort?.column === column ? sort.dir : undefined;
  return (
    <div
      role="columnheader"
      aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}
      className={`relative min-w-0 ${draggable ? "cursor-grab active:cursor-grabbing" : ""} ${dragging ? "opacity-40" : ""}`}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      onKeyDown={(e) => {
        if (!onMove || !e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        onMove(e.key === "ArrowLeft" ? -1 : 1);
      }}
      title={draggable ? m["grid.drag_column"]() : undefined}
    >
      {dropSide && (
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent ${dropSide === "before" ? "-left-px" : "-right-px"}`}
        />
      )}
      <SortButton label={label} dir={dir} onPress={() => onSort(column)} className="w-full">
        {children}
      </SortButton>
      <ColumnResizer label={m["grid.resize_column"]()} onResize={onResize} />
    </div>
  );
}

function SortButton(props: { label: string; dir: "asc" | "desc" | undefined; onPress: () => void; className?: string; children: ReactNode }) {
  const { label, dir, onPress, className = "", children } = props;
  // After a click the hover hint stays hidden until the pointer leaves, so
  // clicking through ▲ → ▼ → off shows "off" as no arrow at all.
  const [clicked, setClicked] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        setClicked(true);
        onPress();
      }}
      onMouseLeave={() => setClicked(false)}
      title={m["grid.sort_by"]({ column: label })}
      aria-pressed={dir !== undefined}
      className={`group flex min-w-0 items-center px-3 py-2 text-left hover:bg-default/60 hover:text-foreground ${className}`}
    >
      <span className="flex min-w-0 items-center truncate">{children}</span>
      <span
        className={`ml-1.5 text-[10px] ${dir ? "text-foreground" : clicked ? "invisible" : "invisible text-muted group-hover:visible"}`}
        aria-hidden
      >
        {dir === "desc" ? "▼" : "▲"}
      </span>
    </button>
  );
}

function KeyCell(props: { entryKey: string; full: boolean; source: string | undefined; onOpen: () => void; onAdd: (path: string) => void }) {
  const { entryKey, full, source, onOpen, onAdd } = props;
  return (
    <div role="rowheader" className="group flex min-w-0 items-start gap-1 px-3 py-3">
      <button
        type="button"
        tabIndex={-1}
        onClick={onOpen}
        className="min-w-0 truncate rounded text-left font-mono text-[13px] decoration-accent/60 underline-offset-2 hover:text-accent hover:underline"
        title={`${m["grid.open_record"]({ key: entryKey })}${source ? `\n${source}` : ""}`}
      >
        {full ? entryKey : lastSegment(entryKey)}
      </button>
      <CopyKeyButton path={entryKey} className="invisible mt-px p-0.5 group-hover:visible" />
      <AddAtKeyMenu entryKey={entryKey} onAdd={onAdd} className="invisible mt-px size-[18px] group-hover:visible" />
    </div>
  );
}

function CellView(props: {
  pos: Pos;
  cell: Cell | undefined;
  declarations: Declaration[];
  baseVariables: string[] | undefined;
  mismatch: { absent: string[]; extra: string[] } | undefined;
  problems: MessageProblem[];
  tabbable: boolean;
  onFocus: () => void;
  /** Starts editing; for a message with variants, the case at `variant`. */
  onEdit: (variant?: number) => void;
  /** Moves to the neighbour; false at the grid's edge. */
  onMove: (dir: EditorExit) => boolean;
  onFilterGroup: () => void;
  onOpen: () => void;
}) {
  const { pos, cell, declarations, baseVariables, mismatch, problems, tabbable, onFocus, onEdit, onMove, onFilterGroup, onOpen } = props;

  const onKeyDown = (e: KeyboardEvent) => {
    const moves: Record<string, EditorExit> = { ArrowDown: "down", ArrowUp: "up", ArrowLeft: "left", ArrowRight: "right" };
    const dir = moves[e.key];
    if (dir) {
      e.preventDefault();
      onMove(dir);
    } else if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Tab goes cell to cell through the grid; past its last cell, focus leaves it.
      if (onMove(e.shiftKey ? "prev" : "next")) e.preventDefault();
    } else if (e.key === "Enter" && e.altKey) {
      e.preventDefault();
      onOpen();
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      onEdit();
    } else if (e.key === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      onFilterGroup();
    }
  };

  const common = {
    "data-key": pos.key,
    "data-locale": pos.locale,
    tabIndex: tabbable ? 0 : -1,
    onFocus,
    onKeyDown,
    onClick: () => onEdit(),
    className:
      "block min-h-9 w-full rounded-md px-2 py-1.5 text-left text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-focus",
  };

  const warnings = [
    ...(mismatch?.absent.length ? [m["variables.absent"]({ variables: formatVariables(mismatch.absent) })] : []),
    ...(mismatch?.extra.length ? [m["variables.extra"]({ variables: formatVariables(mismatch.extra) })] : []),
    ...problems.map((p) => problemText(p, pos.locale)),
  ];
  const warning = warnings.length > 0 && (
    <span className="ml-1.5 inline-flex translate-y-0.5 text-warning" title={warnings.join("\n")}>
      <Warning className="size-3.5" />
    </span>
  );

  if (!cell) {
    return (
      <div {...common} role="button" className={`${common.className} cursor-text bg-danger-soft/50 text-danger-soft-foreground/80 hover:bg-danger-soft`}>
        <span className="text-xs italic">{m["grid.missing"]()}</span>
      </div>
    );
  }

  if (cell.variants) {
    const selectors = cell.selectors ?? [];
    return (
      <div {...common} role="button" title={m["variants.edit_hint"]()} className={`${common.className} space-y-0.5 ${cell.editable ? "" : "cursor-default bg-surface-secondary/60 text-muted"}`}>
        {cell.variants.map((v, i) => (
          <div
            key={i}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(i);
            }}
            className="-mx-1 flex cursor-text items-baseline gap-1.5 rounded px-1 hover:bg-default"
          >
            <span className="shrink-0">
              <MatchLabel variant={v} selectors={selectors} declarations={declarations} locale={pos.locale} compact />
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap">
              {v.text.trim() ? <MessageText text={v.text} known={baseVariables} /> : <span className="text-xs text-warning-soft-foreground/80 italic">{m["grid.empty"]()}</span>}
            </span>
          </div>
        ))}
        {warning}
      </div>
    );
  }

  const empty = cell.text.trim() === "";
  return (
    <div
      {...common}
      role="button"
      className={`${common.className} whitespace-pre-wrap break-words ${
        !cell.editable
          ? "cursor-default bg-surface-secondary/60 text-muted"
          : empty
            ? "cursor-text bg-warning-soft/50 hover:bg-warning-soft"
            : "cursor-text hover:bg-default"
      }`}
    >
      {empty ? (
        <span className="text-xs italic text-warning-soft-foreground/80">{m["grid.empty"]()}</span>
      ) : (
        <MessageText text={cell.text} known={baseVariables} />
      )}
      {!cell.editable && <Lock className="ml-1 inline size-3" aria-label={m["grid.read_only"]()} />}
      {warning}
    </div>
  );
}

/**
 * Editing one case of a message with variants, in the cell: the other cases
 * stay in view, the one being edited is a field. Enter saves and goes to the
 * next case (then the next row), like a column of cells.
 */
function VariantsEditor(props: {
  entry: Entry;
  locale: string;
  draft: MessageDraft;
  index: number;
  declarations: Declaration[];
  variables: string[];
  placeholder: string | undefined;
  onSave: (draft: MessageDraft) => Promise<void>;
  onClose: (exit: EditorExit) => void;
}) {
  const { entry, locale, draft, index, declarations, variables, placeholder, onSave, onClose } = props;
  return (
    <div className="space-y-0.5 rounded-md px-2 py-1.5 text-sm leading-relaxed">
      {draft.variants.map((v, i) =>
        i === index ? (
          <CellEditor
            key={`${i}:${JSON.stringify(v.match)}`}
            label={`${entry.key} (${locale}) – ${Object.values(v.match).join(", ")}`}
            caption={
              <div className="mb-0.5">
                <MatchLabel variant={v} selectors={draft.selectors} declarations={declarations} locale={locale} />
              </div>
            }
            initial={v.text}
            baseVariables={undefined}
            known={variables}
            variables={variables}
            placeholder={placeholder}
            onSave={(text) => onSave({ ...draft, variants: draft.variants.map((x, j) => (j === i ? { ...x, text } : x)) })}
            onClose={onClose}
          />
        ) : (
          <div key={i} className="flex items-baseline gap-1.5 text-muted">
            <span className="shrink-0">
              <MatchLabel variant={v} selectors={draft.selectors} declarations={declarations} locale={locale} compact />
            </span>
            <span className="min-w-0 truncate">{v.text ? <MessageText text={v.text} /> : "…"}</span>
          </div>
        ),
      )}
    </div>
  );
}
