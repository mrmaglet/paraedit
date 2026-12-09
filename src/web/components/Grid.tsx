import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Tooltip } from "@heroui/react";
import type { Cell, Entry } from "../../shared/types.ts";
import { cellIsEmpty, lastSegment, type Issues, type Sort, type SortColumn } from "../../shared/filter.ts";
import { CellEditor, formatVariables, type EditorExit } from "./CellEditor.tsx";
import { m } from "../i18n.ts";
import { MessageText } from "./MessageText.tsx";
import { Check, Copy, Lock, Warning } from "./icons.tsx";
import { Flag } from "./Flag.tsx";

export type GridRow =
  | { type: "group"; path: string; count: number }
  | { type: "entry"; entry: Entry; issues: Issues };

type Pos = { key: string; locale: string };

export function Grid(props: {
  rows: GridRow[];
  locales: string[];
  baseLocale: string;
  scope: string;
  onScope: (scope: string) => void;
  onSave: (key: string, locale: string, text: string) => Promise<void>;
  /** Undefined: key order, grouped by namespace. */
  sort: Sort | undefined;
  onSort: (column: SortColumn) => void;
}) {
  const { rows, locales, baseLocale, scope, onScope, onSave, sort, onSort } = props;
  // Without group rows the key column shows whole key paths.
  const flat = !rows.some((r) => r.type === "group");
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Pos>();
  const [editing, setEditing] = useState<Pos>();

  const entryIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.type === "entry" && map.set(row.entry.key, i));
    return map;
  }, [rows]);
  const editingIndex = editing ? entryIndex.get(editing.key) : undefined;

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
      if (editingIndex !== undefined && !indexes.includes(editingIndex)) {
        indexes.push(editingIndex);
        indexes.sort((a, b) => a - b);
      }
      return indexes;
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

  /** Moves from a cell to its neighbour; skips group rows; returns undefined at the edges. */
  const neighbour = useCallback(
    (pos: Pos, dir: EditorExit): Pos | undefined => {
      const col = locales.indexOf(pos.locale);
      if (dir === "left") return col > 0 ? { key: pos.key, locale: locales[col - 1]! } : undefined;
      if (dir === "right") return col < locales.length - 1 ? { key: pos.key, locale: locales[col + 1]! } : undefined;
      if (dir === "stay") return pos;
      const step = dir === "down" ? 1 : -1;
      for (let i = (entryIndex.get(pos.key) ?? 0) + step; i >= 0 && i < rows.length; i += step) {
        const row = rows[i]!;
        if (row.type === "entry") return { key: row.entry.key, locale: pos.locale };
      }
      return undefined;
    },
    [entryIndex, locales, rows],
  );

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

  const columns = `minmax(200px, 0.8fr) repeat(${locales.length}, minmax(240px, 1fr))`;
  const gridStyle: CSSProperties = { gridTemplateColumns: columns };

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" role="grid" aria-rowcount={rows.length + 1}>
      <div className="min-w-fit">
        <div
          role="row"
          className="sticky top-0 z-20 grid border-b border-separator bg-background-secondary/95 text-xs font-medium text-muted backdrop-blur"
          style={gridStyle}
        >
          <SortHeader column="key" label={m["grid.key_column"]()} sort={sort ?? { column: "key", dir: "asc" }} onSort={onSort}>
            {flat ? m["grid.full_key"]() : m["grid.key_column"]()}
          </SortHeader>
          {locales.map((locale) => (
            <SortHeader key={locale} column={`locale:${locale}`} label={locale} sort={sort} onSort={onSort}>
              <Flag locale={locale} className="mr-1.5" />
              <span className="font-mono text-foreground">{locale}</span>
              {locale === baseLocale && <span className="ml-1.5 text-muted">{m["grid.base"]()}</span>}
            </SortHeader>
          ))}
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
                >
                  <GroupHeader path={row.path} count={row.count} scope={scope} onScope={onScope} />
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
                className="absolute inset-x-0 top-0 grid border-b border-separator hover:bg-surface-secondary/40"
                style={{ ...style, ...gridStyle }}
              >
                <KeyCell entryKey={entry.key} full={flat} source={entry.source} />
                {locales.map((locale) => {
                  const pos = { key: entry.key, locale };
                  const isEditing = editing?.key === entry.key && editing.locale === locale;
                  const cell = entry.cells[locale];
                  const mismatch = issues.mismatch.find((m) => m.locale === locale);
                  return (
                    <div key={locale} role="gridcell" className="min-w-0 px-1.5 py-1.5">
                      {isEditing ? (
                        <CellEditor
                          label={`${entry.key} (${locale})`}
                          initial={cell?.text ?? ""}
                          baseVariables={locale === baseLocale || !base || cellIsEmpty(base) ? undefined : base.variables}
                          onSave={(text) => onSave(entry.key, locale, text)}
                          onClose={(exit) => {
                            setEditing((current) =>
                              current?.key === pos.key && current.locale === pos.locale ? undefined : current,
                            );
                            const next = neighbour(pos, exit) ?? pos;
                            focusCell(next);
                            if (exit !== "stay" && next !== pos && rowsEntry(rows, entryIndex, next.key)?.cells[next.locale]?.editable !== false) {
                              setEditing(next);
                            }
                          }}
                        />
                      ) : (
                        <CellView
                          pos={pos}
                          cell={cell}
                          baseVariables={locale === baseLocale ? undefined : base?.variables}
                          mismatch={mismatch}
                          tabbable={tabStop?.key === entry.key && tabStop.locale === locale}
                          onFocus={() => setActive(pos)}
                          onEdit={() => {
                            if (cell?.editable === false) return;
                            setActive(pos);
                            setEditing(pos);
                          }}
                          onMove={(dir) => {
                            const next = neighbour(pos, dir);
                            if (next) focusCell(next);
                          }}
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

function GroupHeader(props: { path: string; count: number; scope: string; onScope: (scope: string) => void }) {
  const { path, count, scope, onScope } = props;
  const segments = path ? path.split(".") : [];
  return (
    <div className="flex items-center gap-1 border-b border-separator bg-surface-secondary px-3 py-1.5 text-xs">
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
      <span className="ml-auto text-muted tabular-nums">{count}</span>
    </div>
  );
}

function SortHeader(props: {
  column: SortColumn;
  label: string;
  sort: Sort | undefined;
  onSort: (column: SortColumn) => void;
  children: ReactNode;
}) {
  const { column, label, sort, onSort, children } = props;
  const dir = sort?.column === column ? sort.dir : undefined;
  return (
    <div role="columnheader" aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"} className="min-w-0">
      <button
        type="button"
        onClick={() => onSort(column)}
        title={m["grid.sort_by"]({ column: label })}
        className="group flex w-full items-center px-3 py-2 text-left hover:bg-default/60 hover:text-foreground"
      >
        <span className="flex min-w-0 items-center truncate">{children}</span>
        <span className={`ml-1.5 text-[10px] ${dir ? "text-foreground" : "invisible text-muted group-hover:visible"}`} aria-hidden>
          {dir === "desc" ? "▼" : "▲"}
        </span>
      </button>
    </div>
  );
}

function KeyCell(props: { entryKey: string; full: boolean; source: string | undefined }) {
  const { entryKey, full, source } = props;
  const [copied, setCopied] = useState(false);
  return (
    <div role="rowheader" className="group flex min-w-0 items-start gap-1 px-3 py-3">
      <span className="min-w-0 truncate font-mono text-[13px]" title={source ? `${entryKey}\n${source}` : entryKey}>
        {full ? entryKey : lastSegment(entryKey)}
      </span>
      <button
        type="button"
        tabIndex={-1}
        aria-label={m["grid.copy_key"]({ key: entryKey })}
        title={m["grid.copy_key"]({ key: entryKey })}
        className="invisible mt-px shrink-0 rounded p-0.5 text-muted group-hover:visible hover:text-foreground"
        onClick={() => {
          void navigator.clipboard?.writeText(entryKey).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

function CellView(props: {
  pos: Pos;
  cell: Cell | undefined;
  baseVariables: string[] | undefined;
  mismatch: { absent: string[]; extra: string[] } | undefined;
  tabbable: boolean;
  onFocus: () => void;
  onEdit: () => void;
  onMove: (dir: EditorExit) => void;
}) {
  const { pos, cell, baseVariables, mismatch, tabbable, onFocus, onEdit, onMove } = props;

  const onKeyDown = (e: KeyboardEvent) => {
    const moves: Record<string, EditorExit> = { ArrowDown: "down", ArrowUp: "up", ArrowLeft: "left", ArrowRight: "right" };
    const dir = moves[e.key];
    if (dir) {
      e.preventDefault();
      onMove(dir);
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      onEdit();
    }
  };

  const common = {
    "data-key": pos.key,
    "data-locale": pos.locale,
    tabIndex: tabbable ? 0 : -1,
    onFocus,
    onKeyDown,
    onClick: onEdit,
    className:
      "block min-h-9 w-full rounded-md px-2 py-1.5 text-left text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-focus",
  };

  if (!cell) {
    return (
      <div {...common} role="button" className={`${common.className} cursor-text bg-danger-soft/50 text-danger-soft-foreground/80 hover:bg-danger-soft`}>
        <span className="text-xs italic">{m["grid.missing"]()}</span>
      </div>
    );
  }

  if (cell.variants) {
    return (
      <Tooltip delay={400}>
        <Tooltip.Trigger className="w-full">
          <div {...common} role="button" aria-disabled className={`${common.className} cursor-default bg-surface-secondary/60 text-muted`}>
            <div className="mb-0.5 flex items-center gap-1 text-[11px] uppercase tracking-wide">
              <Lock className="size-3" /> {m["grid.variant_count"]({ count: cell.variants.length })}
            </div>
            {cell.variants.map((v, i) => (
              <div key={i} className="truncate">
                <span className="mr-1.5 font-mono text-[11px]">{v.match}</span>
                <MessageText text={v.text} />
              </div>
            ))}
          </div>
        </Tooltip.Trigger>
        <Tooltip.Content>{m["grid.variants_read_only"]()}</Tooltip.Content>
      </Tooltip>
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
      {mismatch && (
        <span
          className="ml-1.5 inline-flex translate-y-0.5 text-warning"
          title={[
            mismatch.absent.length ? m["variables.absent"]({ variables: formatVariables(mismatch.absent) }) : "",
            mismatch.extra.length ? m["variables.extra"]({ variables: formatVariables(mismatch.extra) }) : "",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <Warning className="size-3.5" />
        </span>
      )}
    </div>
  );
}

