import { useEffect, useState } from "react";
import type { TreeNode } from "../../shared/filter.ts";
import { ChevronRight, Folder } from "./icons.tsx";
import { m } from "../i18n.ts";

/** Namespace tree from the JSON structure. Selecting a node scopes the table to it (recursively). */
export function Sidebar(props: { tree: TreeNode; scope: string; onScope: (scope: string) => void }) {
  const { tree, scope, onScope } = props;
  const [open, setOpen] = useState<Set<string>>(() => new Set());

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
      <div className="px-3 pt-3 pb-2 text-xs font-medium tracking-wide text-muted uppercase">{m["tree.heading"]()}</div>
      <ul role="tree" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 text-sm">
        <Row
          label={m["tree.all_keys"]()}
          node={tree}
          depth={0}
          selected={scope === ""}
          expanded={undefined}
          onSelect={() => onScope("")}
          onToggle={() => {}}
        />
        {tree.children.map((child) => (
          <Branch key={child.path} node={child} depth={0} scope={scope} open={open} onScope={onScope} onToggle={toggle} />
        ))}
      </ul>
    </nav>
  );
}

function Branch(props: {
  node: TreeNode;
  depth: number;
  scope: string;
  open: Set<string>;
  onScope: (scope: string) => void;
  onToggle: (path: string) => void;
}) {
  const { node, depth, scope, open, onScope, onToggle } = props;
  const hasChildren = node.children.length > 0;
  const expanded = hasChildren ? open.has(node.path) : undefined;
  return (
    <>
      <Row
        label={node.name}
        node={node}
        depth={depth}
        selected={scope === node.path}
        expanded={expanded}
        onSelect={() => onScope(node.path)}
        onToggle={() => onToggle(node.path)}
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
  depth: number;
  selected: boolean;
  expanded: boolean | undefined;
  onSelect: () => void;
  onToggle: () => void;
}) {
  const { label, node, depth, selected, expanded, onSelect, onToggle } = props;
  return (
    <li role="treeitem" aria-selected={selected} aria-expanded={expanded}>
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
          <span className="truncate">{label}</span>
        </button>
        {node.missing > 0 && (
          <span
            className="rounded-full bg-danger-soft px-1.5 text-[11px] font-medium text-danger-soft-foreground tabular-nums"
            title={m["tree.missing_count"]({ count: node.missing })}
          >
            {node.missing}
          </span>
        )}
        <span className="text-xs text-muted tabular-nums">{node.count}</span>
      </div>
    </li>
  );
}
