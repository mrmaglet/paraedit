import { useDeferredValue, useEffect, useMemo, useState, type Ref } from "react";
import { SearchField, Tooltip } from "@heroui/react";
import { filterTree, type TreeNode } from "../../shared/filter.ts";
import { ChevronRight, Folder, PanelLeft, Plus } from "./icons.tsx";
import { Flag } from "./Flag.tsx";
import { SettingSwitch } from "./SettingSwitch.tsx";
import { m } from "../i18n.ts";
import { useKeyMenu } from "./KeyActions.tsx";

/** Namespace tree from the JSON structure. Selecting a node scopes the table to it, with or without its subfolders. */
export function Sidebar(props: {
  tree: TreeNode;
  scope: string;
  onScope: (scope: string) => void;
  locales: string[];
  /** Folders show the keys of their subfolders too. */
  recursive: boolean;
  onRecursive: (recursive: boolean) => void;
  /** Starts a new key in a folder ("" is the root level). */
  onAdd: (path: string) => void;
  /** Hides the whole panel. */
  onHide: () => void;
  hideRef: Ref<HTMLButtonElement>;
}) {
  const { scope, onScope, locales, recursive, onRecursive, onAdd, onHide, hideRef } = props;
  // Without folders in folders there is nothing to choose.
  const nested = props.tree.children.some((child) => child.children.length > 0);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [filterText, setFilterText] = useState("");
  const deferred = useDeferredValue(filterText);
  const { tree, expand } = useMemo(() => filterTree(props.tree, deferred), [props.tree, deferred]);
  const isOpen = useMemo(() => (expand.size ? new Set([...open, ...expand]) : open), [open, expand]);

  // Keep the selected node's ancestors expanded.
  useEffect(() => {
    if (!scope) return;
    setOpen((current) => {
      const next = new Set(current);
      const parts = scope.split(".");
      for (let i = 1; i <= parts.length; i++) next.add(parts.slice(0, i).join("."));
      return next;
    });
  }, [scope]);

  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  return (
    <nav aria-label={m["tree.label"]()} className="flex h-full flex-col overflow-hidden">
      <div className="flex items-center justify-between py-2 pr-2 pl-3">
        <span className="text-xs font-medium tracking-wide text-muted uppercase">{m["tree.heading"]()}</span>
        <button
          ref={hideRef}
          type="button"
          aria-expanded
          aria-controls="sidebar"
          aria-keyshortcuts="Control+B Meta+B"
          aria-label={m["tree.hide_panel"]()}
          title={`${m["tree.hide_panel"]()} (Ctrl+B)`}
          className="grid size-7 shrink-0 place-items-center rounded text-muted hover:bg-default hover:text-foreground"
          onClick={onHide}
        >
          <PanelLeft className="size-4" />
        </button>
      </div>
      <div className="px-2 pb-2">
        <SearchField aria-label={m["tree.filter_label"]()} value={filterText} onChange={setFilterText} className="w-full">
          <SearchField.Group className="h-8">
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={m["tree.filter_placeholder"]()} className="text-sm" />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      </div>
      <ul role="tree" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 text-sm">
        <Row
          label={m["tree.all_keys"]()}
          node={props.tree}
          count={props.tree.count}
          depth={0}
          selected={scope === ""}
          expanded={undefined}
          locales={locales}
          highlight=""
          onSelect={() => onScope("")}
          onToggle={() => {}}
          onAdd={() => onAdd("")}
        />
        {tree.children.map((child) => (
          <Branch
            key={child.path}
            node={child}
            depth={0}
            scope={scope}
            open={isOpen}
            locales={locales}
            highlight={deferred.trim()}
            recursive={recursive}
            onScope={onScope}
            onToggle={toggle}
            onAdd={onAdd}
          />
        ))}
        {deferred.trim() && tree.children.length === 0 && <li className="px-3 py-2 text-xs text-muted">{m["tree.no_folders"]()}</li>}
      </ul>
      {nested && (
        <div className="border-t border-separator px-3 py-2">
          <SettingSwitch wide label={m["tree.include_subfolders"]()} isSelected={recursive} onChange={onRecursive} />
        </div>
      )}
    </nav>
  );
}

function Branch(props: {
  node: TreeNode;
  depth: number;
  scope: string;
  open: Set<string>;
  locales: string[];
  highlight: string;
  recursive: boolean;
  onScope: (scope: string) => void;
  onToggle: (path: string) => void;
  onAdd: (path: string) => void;
}) {
  const { node, depth, scope, open, locales, highlight, recursive, onScope, onToggle, onAdd } = props;
  const hasChildren = node.children.length > 0;
  const expanded = hasChildren ? open.has(node.path) : undefined;
  return (
    <>
      <Row
        label={node.name}
        node={node}
        count={recursive ? node.count : node.direct}
        depth={depth}
        selected={scope === node.path}
        expanded={expanded}
        locales={locales}
        highlight={highlight}
        onSelect={() => onScope(node.path)}
        onToggle={() => onToggle(node.path)}
        onAdd={() => onAdd(node.path)}
      />
      {expanded &&
        node.children.map((child) => (
          <Branch key={child.path} {...props} node={child} depth={depth + 1} />
        ))}
    </>
  );
}

function Row(props: {
  label: string;
  node: TreeNode;
  /** Keys the table shows when this row is selected. */
  count: number;
  depth: number;
  selected: boolean;
  expanded: boolean | undefined;
  locales: string[];
  highlight: string;
  onSelect: () => void;
  onToggle: () => void;
  onAdd: () => void;
}) {
  const { label, node, count, depth, selected, expanded, locales, highlight, onSelect, onToggle, onAdd } = props;
  const addLabel = node.path ? m["create.add_in"]({ path: node.path }) : m["create.add_at_root"]();
  const keyMenu = useKeyMenu();
  return (
    <li role="treeitem" aria-selected={selected} aria-expanded={expanded} onContextMenu={keyMenu({ kind: "folder", path: node.path })}>
      <div
        className={`group flex items-center gap-1 rounded-md pr-2 ${
          selected ? "bg-accent-soft text-accent-soft-foreground" : "hover:bg-default"
        }`}
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? m["tree.collapse"]() : m["tree.expand"]()}
          className={`grid size-5 shrink-0 place-items-center rounded text-muted ${expanded === undefined ? "invisible" : ""}`}
          onClick={onToggle}
        >
          <ChevronRight className={`size-3.5 transition-transform ${expanded ? "rotate-90" : ""}`} />
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left outline-none focus-visible:underline"
          onClick={onSelect}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" && expanded === false) onToggle();
            if (e.key === "ArrowLeft" && expanded === true) onToggle();
          }}
          title={node.path || m["tree.all_keys"]()}
        >
          <Folder className="size-3.5 shrink-0 text-muted" />
          <span className="truncate">
            <Highlighted text={label} part={highlight} />
          </span>
        </button>
        {node.missing > 0 && <GapBadge node={node} label={label} locales={locales} />}
        {node.warnings > 0 && <WarningBadge node={node} label={label} locales={locales} />}
        {/* The button lies on top of the count and takes its place while the row is pointed at, so nothing moves. */}
        <span className="relative min-w-4 text-right text-xs text-muted tabular-nums">
          <span className="group-focus-within:invisible group-hover:invisible">{count}</span>
          <button
            type="button"
            onClick={onAdd}
            aria-label={addLabel}
            title={addLabel}
            className="invisible absolute top-1/2 -right-1 grid size-5 -translate-y-1/2 place-items-center rounded text-muted group-focus-within:visible group-hover:visible hover:bg-background hover:text-accent"
          >
            <Plus className="size-3.5" />
          </button>
        </span>
      </div>
    </li>
  );
}

/** The missing count, with a tooltip that splits it up per language. */
function GapBadge(props: { node: TreeNode; label: string; locales: string[] }) {
  const { node, label, locales } = props;
  const rows = locales.flatMap((locale) => {
    const gap = node.gaps[locale];
    return gap && (gap.missing || gap.empty) ? [{ locale, ...gap }] : [];
  });
  return (
    <Tooltip delay={150} closeDelay={0}>
      <Tooltip.Trigger
        aria-label={m["tree.missing_count"]({ count: node.missing })}
        className="cursor-help rounded-full bg-danger-soft px-1.5 text-[11px] font-medium text-danger-soft-foreground tabular-nums"
      >
        {node.missing}
      </Tooltip.Trigger>
      <Tooltip.Content placement="right" className="max-w-72">
        <p className="mb-1 font-medium">{m["tree.gaps_heading"]({ path: node.path || label })}</p>
        <table className="text-xs">
          <tbody>
            {rows.map((row) => (
              <tr key={row.locale}>
                <td className="py-0.5 pr-2">
                  <Flag locale={row.locale} />
                </td>
                <td className="pr-3 font-mono">{row.locale}</td>
                <td className="pr-3 tabular-nums">{row.missing > 0 && m["tree.gaps_missing"]({ count: row.missing })}</td>
                <td className="tabular-nums opacity-80">{row.empty > 0 && m["tree.gaps_empty"]({ count: row.empty })}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 opacity-70">{m["tree.gaps_keys"]({ count: node.missing })}</p>
      </Tooltip.Content>
    </Tooltip>
  );
}

/** The count of keys with variable warnings, with a tooltip that splits it up per language. */
function WarningBadge(props: { node: TreeNode; label: string; locales: string[] }) {
  const { node, label, locales } = props;
  const rows = locales.flatMap((locale) => (node.mismatches[locale] ? [{ locale, count: node.mismatches[locale] }] : []));
  return (
    <Tooltip delay={150} closeDelay={0}>
      <Tooltip.Trigger
        aria-label={m["tree.warning_count"]({ count: node.warnings })}
        className="cursor-help rounded-full bg-warning-soft px-1.5 text-[11px] font-medium text-warning-soft-foreground tabular-nums"
      >
        {node.warnings}
      </Tooltip.Trigger>
      <Tooltip.Content placement="right" className="max-w-72">
        <p className="mb-1 font-medium">{m["tree.warnings_heading"]({ path: node.path || label })}</p>
        <table className="text-xs">
          <tbody>
            {rows.map((row) => (
              <tr key={row.locale}>
                <td className="py-0.5 pr-2">
                  <Flag locale={row.locale} />
                </td>
                <td className="pr-3 font-mono">{row.locale}</td>
                <td className="tabular-nums">{m["tree.warnings_locale"]({ count: row.count })}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 opacity-70">{m["tree.warnings_keys"]({ count: node.warnings })}</p>
      </Tooltip.Content>
    </Tooltip>
  );
}

function Highlighted(props: { text: string; part: string }) {
  const { text, part } = props;
  const at = part ? text.toLowerCase().indexOf(part.toLowerCase()) : -1;
  if (at === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-warning-soft text-inherit">{text.slice(at, at + part.length)}</mark>
      {text.slice(at + part.length)}
    </>
  );
}
