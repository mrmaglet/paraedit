import { useEffect, useMemo, useRef, useState, type Ref } from "react";
import { Button, Dropdown, Header, Label } from "@heroui/react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { lastSegment, warningLocales, type Issues, type Sort } from "../../shared/filter.ts";
import { FilterField, type GridRow } from "./Grid.tsx";
import { ArrowUpDown, Check, ChevronDown, ChevronUp, Warning } from "./icons.tsx";
import { m } from "../i18n.ts";
import { AddAtKeyMenu, AddInButton, CopyKeyButton, useKeyMenu } from "./KeyActions.tsx";

const ROW_HEIGHT = 28;

/** 0-based place of the open key among the keys listed, and their count. */
export type Position = { index: number; total: number };

/**
 * The key panel: the keys as a narrow list beside the record, instead of the table,
 * with the open key marked. Follows the same search, filters, grouping and sort as
 * the table, but has no pages. Where there is no room for a
 * column (by the width of the surrounding @container) only the bar with the
 * position and previous/next is shown, above the record.
 */
export function KeyList(props: {
  ref?: Ref<HTMLElement>;
  /** Every row of the table, not just the page's. */
  rows: GridRow[];
  /** The key open as a record; may be missing from the rows. Undefined when there is none to open. */
  current: string | undefined;
  /** Undefined when the open key is not among the keys. */
  position: Position | undefined;
  onOpen: (key: string) => void;
  /** Opens the previous (-1) or next (1) key. */
  onStep: (step: -1 | 1) => void;
  /** The filter on the keys: the same as the table's key column filter. */
  filter: string;
  onFilter: (value: string) => void;
  /** Starts a new key below a path: a folder, or a key that gets a level of its own. */
  onAdd: (path: string) => void;
} & SortProps) {
  const { rows, current, position, onOpen, onStep, filter, onFilter, onAdd } = props;
  const keyMenu = useKeyMenu();
  const scrollRef = useRef<HTMLDivElement>(null);
  // Without group rows the list shows whole key paths, like the table.
  const flat = !rows.some((r) => r.type === "group");

  const indexes = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, i) => row.type === "entry" && map.set(row.entry.key, i));
    return map;
  }, [rows]);
  const currentIndex = current === undefined ? undefined : indexes.get(current);

  // One key is in the tab order, so Tab doesn't go through them all: the open one, until ↑/↓ move on from it.
  const [focused, setFocused] = useState<string>();
  useEffect(() => setFocused(undefined), [current]);
  const tabIndexAt = (focused !== undefined ? indexes.get(focused) : undefined) ?? currentIndex ?? rows.findIndex((r) => r.type === "entry");

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    // Keeps a few neighbours in sight on both sides of the open key.
    scrollPaddingStart: ROW_HEIGHT * 3,
    scrollPaddingEnd: ROW_HEIGHT * 3,
    getItemKey: (i) => {
      const row = rows[i]!;
      return row.type === "group" ? `g:${row.path}` : row.entry.key;
    },
    // The key in the tab order stays mounted when scrolled away.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range);
      if (tabIndexAt >= 0 && !shown.includes(tabIndexAt)) shown.push(tabIndexAt);
      return shown.sort((a, b) => a - b);
    },
  });

  // Also when the column appears, as the window gets wider.
  const visible = (virtualizer.scrollRect?.height ?? 0) > 0;
  const placed = useRef(false);
  useEffect(() => {
    if (!visible || currentIndex === undefined) return;
    virtualizer.scrollToIndex(currentIndex, { align: placed.current ? "auto" : "center" });
    placed.current = true;
  }, [visible, currentIndex, virtualizer]);

  /** Moves the focus (not the open key) to the next key up or down, past group rows. */
  const moveFocus = (from: number, step: -1 | 1) => {
    let at = from + step;
    while (rows[at]?.type === "group") at += step;
    const row = rows[at];
    if (row?.type !== "entry") return;
    const key = row.entry.key;
    setFocused(key);
    virtualizer.scrollToIndex(at, { align: "auto" });
    requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }));
  };

  return (
    <nav
      ref={props.ref}
      aria-label={m["record.list_label"]()}
      className="flex shrink-0 flex-col border-b border-separator @3xl:w-[var(--key-w,16rem)] @3xl:border-r @3xl:border-b-0"
    >
      <div className="flex items-center gap-1 py-2 pr-2 pl-4 @3xl:border-b @3xl:border-separator">
        <SortMenu grouped={props.grouped} sort={props.sort} onSort={props.onSort} groupSort={props.groupSort} onGroupSort={props.onGroupSort} />
        <Stepper position={position} onStep={onStep} />
      </div>
      <div className="hidden px-3 pt-2 pb-1 @3xl:block">
        <FilterField
          column="key"
          value={filter}
          label={m["grid.column_filter_label"]({ column: flat ? m["grid.full_key"]() : m["grid.key_column"]() })}
          onChange={onFilter}
          onLeave={(to) => {
            if (to === "back") return (document.activeElement as HTMLElement | null)?.blur();
            // Enter or ↓ goes on to the keys: the one in the tab order.
            const row = rows[tabIndexAt];
            if (row?.type !== "entry") return;
            virtualizer.scrollToIndex(tabIndexAt, { align: "auto" });
            requestAnimationFrame(() => scrollRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.entry.key)}"]`)?.focus({ preventScroll: true }));
          }}
        />
      </div>
      {current !== undefined && !position && <p className="px-4 py-2 text-xs text-muted">{m["record.not_in_list"]()}</p>}
      <div ref={scrollRef} className="hidden min-h-0 flex-1 overflow-y-auto py-1 @3xl:block">
        <ul className="relative text-sm" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index]!;
            const style = { height: item.size, transform: `translateY(${item.start}px)` };
            if (row.type === "group") {
              const path = row.path || m["grid.root_level"]();
              return (
                <li
                  key={item.key}
                  className="group absolute inset-x-0 top-0 flex items-end gap-0.5 pr-2 pb-1 pl-4"
                  style={style}
                  onContextMenu={keyMenu({ kind: "folder", path: row.path })}
                >
                  {/* Cut off at the start: the end of the path tells folders apart. */}
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted [direction:rtl]" title={path}>
                    <bdi dir="ltr">{path}</bdi>
                  </span>
                  {row.path && <CopyKeyButton path={row.path} className="invisible size-5 group-hover:visible hover:bg-default" />}
                  <AddInButton path={row.path} onAdd={onAdd} className="invisible size-5 group-hover:visible hover:bg-default" />
                </li>
              );
            }
            const { entry, issues } = row;
            const isCurrent = item.index === currentIndex;
            return (
              <li key={item.key} className="absolute inset-x-0 top-0 px-1.5" style={style} onContextMenu={keyMenu({ kind: "key", path: entry.key })}>
                <div className={`group flex h-full items-center rounded-md pr-1 ${isCurrent ? "bg-accent-soft text-accent-soft-foreground" : "hover:bg-default"}`}>
                <button
                  type="button"
                  data-key={entry.key}
                  tabIndex={item.index === tabIndexAt ? 0 : -1}
                  aria-current={isCurrent || undefined}
                  title={entry.key}
                  onClick={() => onOpen(entry.key)}
                  onKeyDown={(e) => {
                    if (e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                    e.preventDefault();
                    moveFocus(item.index, e.key === "ArrowUp" ? -1 : 1);
                  }}
                  className={`flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 text-left font-mono text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset ${
                    flat ? "pl-2.5" : "pl-5"
                  } ${isCurrent ? "font-medium" : ""}`}
                >
                  <span className={`min-w-0 flex-1 truncate ${flat ? "[direction:rtl] text-left" : ""}`}>
                    <bdi dir="ltr">{flat ? entry.key : lastSegment(entry.key)}</bdi>
                  </span>
                  <Marks issues={issues} />
                </button>
                {/* Out of the flow until pointed at, so the key's name keeps its width. */}
                <div className="hidden shrink-0 items-center group-hover:flex has-[[aria-expanded=true]]:flex">
                  <CopyKeyButton path={entry.key} className="size-5 hover:bg-background" />
                  <AddAtKeyMenu entryKey={entry.key} onAdd={onAdd} className="size-5 hover:bg-background" />
                </div>
                </div>
              </li>
            );
          })}
        </ul>
        {/* Without an open key, the empty state beside the list says so. */}
        {current !== undefined && rows.length === 0 && <p className="px-4 py-2 text-xs text-muted">{m["empty.no_match"]()}</p>}
      </div>
    </nav>
  );
}

type Direction = Sort["dir"];

/** The sort shared with the table: what its key column's header sorts. */
type SortProps = {
  /** Under folder headers, which have an order of their own. */
  grouped: boolean;
  /** Undefined: key order. By a language's text when that was chosen in the table. */
  sort: Sort | undefined;
  /** Sorts by key: inside each group when grouped, or else by the whole path. */
  onSort: (dir: Direction) => void;
  groupSort: Direction;
  onGroupSort: (dir: Direction) => void;
};

/** The panel's heading, which opens the sort menu: the groups (when grouped) and the keys. */
function SortMenu(props: SortProps) {
  const { grouped, sort, onSort, groupSort, onGroupSort } = props;
  const keyDir = !sort ? "asc" : sort.column === "key" ? sort.dir : undefined;
  const textSort = sort && sort.column !== "key" ? sort : undefined;
  const directions: Record<Direction, string> = { asc: m["record.list_sort_asc"](), desc: m["record.list_sort_desc"]() };
  const section = (heading: string, selected: Direction | undefined, onSelect: (dir: Direction) => void, className?: string) => (
    <Dropdown.Section
      aria-label={heading}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={selected ? [`${heading}:${selected}`] : []}
      className={className}
    >
      <Header>{heading}</Header>
      {(["asc", "desc"] as const).map((dir) => (
        <Dropdown.Item key={dir} id={`${heading}:${dir}`} textValue={`${heading} ${directions[dir]}`} onAction={() => onSelect(dir)}>
          <Label>{directions[dir]}</Label>
          {selected === dir && <Check className="ml-auto size-3.5" />}
        </Dropdown.Item>
      ))}
    </Dropdown.Section>
  );
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" aria-label={m["record.list_sort_label"]()} className="-ml-2 gap-1.5 px-2 text-muted">
        <span className="btn-label text-xs font-medium tracking-wide uppercase">{m["record.list_label"]()}</span>
        <ArrowUpDown className="size-3.5 shrink-0" />
      </Button>
      <Dropdown.Popover placement="bottom start">
        <Dropdown.Menu aria-label={m["record.list_sort_label"]()}>
          {grouped && section(m["grid.group_column"](), groupSort, onGroupSort)}
          {section(grouped ? m["grid.key_column"]() : m["grid.full_key"](), keyDir, onSort, grouped ? "border-t border-separator" : undefined)}
          {/* Chosen in the table: shown, so the order is no mystery, until a key order replaces it. */}
          {textSort && (
            <Dropdown.Section aria-label={m["record.list_sort_text"]()} className="border-t border-separator">
              <Header>{m["record.list_sort_text"]()}</Header>
              <Dropdown.Item id="text" textValue={m["record.list_sort_text"]()}>
                <Label>
                  {textSort.column.slice("locale:".length)} · {directions[textSort.dir]}
                </Label>
                <Check className="ml-auto size-3.5" />
              </Dropdown.Item>
            </Dropdown.Section>
          )}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** The open key's place among the keys, and the buttons to the previous and next. At the end of its row. */
export function Stepper(props: { position: Position | undefined; onStep: (step: -1 | 1) => void }) {
  const { position, onStep } = props;
  return (
    <div className="ml-auto flex shrink-0 items-center">
      {position && (
        <span className="mr-1 text-xs whitespace-nowrap text-muted tabular-nums">{m["record.position"]({ index: position.index + 1, total: position.total })}</span>
      )}
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        className="w-7"
        isDisabled={!position || position.index === 0}
        aria-label={m["record.previous"]()}
        onPress={() => onStep(-1)}
      >
        <ChevronUp className="size-4" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        isIconOnly
        className="w-7"
        isDisabled={!position || position.index === position.total - 1}
        aria-label={m["record.next"]()}
        onPress={() => onStep(1)}
      >
        <ChevronDown className="size-4" />
      </Button>
    </div>
  );
}

/** What is left to do in a key: a dot for missing or empty texts, a triangle for warnings. */
function Marks(props: { issues: Issues }) {
  const gaps = [...props.issues.missing, ...props.issues.empty];
  const warnings = warningLocales(props.issues);
  const missingLabel = m["record.list_missing"]({ languages: gaps.join(", ") });
  const warningLabel = m["record.list_warnings"]({ languages: warnings.join(", ") });
  return (
    <>
      {warnings.length > 0 && (
        <span role="img" aria-label={warningLabel} title={warningLabel} className="shrink-0 text-warning">
          <Warning className="size-3.5" />
        </span>
      )}
      {gaps.length > 0 && <span role="img" aria-label={missingLabel} title={missingLabel} className="size-2 shrink-0 rounded-full bg-danger" />}
    </>
  );
}
