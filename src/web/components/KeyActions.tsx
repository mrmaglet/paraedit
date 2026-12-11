import { createContext, use, useCallback, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button, Dropdown, Label } from "@heroui/react";
import { parentOf } from "../../shared/filter.ts";
import { Check, Copy, Pencil, Plus, Trash } from "./icons.tsx";
import { m } from "../i18n.ts";

/**
 * What a key, a group row or a folder offers, wherever it is shown: copy its
 * path and add a key at it, as buttons on the row; and, in the context menu,
 * also rename and delete.
 */

/** A key, or a folder ("" is the root level). */
export type KeyTarget = { kind: "key" | "folder"; path: string };

export type KeyActionHandlers = {
  /** Starts a new key below a path: a folder, or a key that gets a level of its own. */
  onAdd: (path: string) => void;
  onRename: (path: string) => void;
  onRemove: (path: string) => void;
};

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  return { copied, copy };
}

/** Copies a key or folder path; a tick shows for a moment that it was done. */
export function CopyKeyButton(props: { path: string; className?: string }) {
  const { path, className = "" } = props;
  const { copied, copy } = useCopy(path);
  const label = m["grid.copy_key"]({ key: path });
  return (
    <button type="button" tabIndex={-1} aria-label={label} title={label} onClick={copy} className={`grid shrink-0 place-items-center rounded text-muted hover:text-foreground ${className}`}>
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** Adds a key in a folder ("" is the root level). */
export function AddInButton(props: { path: string; onAdd: (path: string) => void; className?: string }) {
  const { path, onAdd, className = "" } = props;
  const label = path ? m["create.add_in"]({ path }) : m["create.add_at_root"]();
  return (
    <button type="button" tabIndex={-1} aria-label={label} title={label} onClick={() => onAdd(path)} className={`grid shrink-0 place-items-center rounded text-muted hover:text-accent ${className}`}>
      <Plus className="size-3.5" />
    </button>
  );
}

/** Adds a key at a key: next to it, or below it as a new level. */
export function AddAtKeyMenu(props: { entryKey: string; onAdd: (path: string) => void; className?: string }) {
  const { entryKey, onAdd, className = "" } = props;
  const parent = parentOf(entryKey);
  const label = m["create.add_menu"]({ key: entryKey });
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" isIconOnly excludeFromTabOrder aria-label={label} className={`min-w-0 shrink-0 rounded p-0 text-muted hover:text-foreground aria-expanded:visible ${className}`}>
        <Plus className="size-3.5" />
      </Button>
      <Dropdown.Popover placement="bottom start">
        <Dropdown.Menu aria-label={label} onAction={(id) => onAdd(id === "below" ? entryKey : parent)}>
          <Dropdown.Item id="beside" textValue={m["create.add_beside"]()}>
            <div>
              <Label>{m["create.add_beside"]()}</Label>
              <p className="font-mono text-xs text-muted">{parent ? `${parent}.…` : "…"}</p>
            </div>
          </Dropdown.Item>
          <Dropdown.Item id="below" textValue={m["create.add_below"]()}>
            <div>
              <Label>{m["create.add_below"]()}</Label>
              <p className="font-mono text-xs text-muted">{`${entryKey}.…`}</p>
            </div>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

// --- Context menu ------------------------------------------------------------

type Opener = (target: KeyTarget, e: MouseEvent) => void;
const KeyMenuContext = createContext<Opener | undefined>(undefined);

/** Where the browser's own menu is the useful one: text being edited or filtered. */
function isTextField(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}

/**
 * `onContextMenu` for a row that stands for a key or a folder. Also opened from
 * the keyboard (the menu key or Shift+F10 on the focused row).
 */
export function useKeyMenu() {
  const open = use(KeyMenuContext);
  return useCallback(
    (target: KeyTarget) => (e: MouseEvent) => {
      if (!open || isTextField(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      open(target, e);
    },
    [open],
  );
}

/** Holds the one context menu of the page, opened where it was asked for. */
export function KeyMenuProvider(props: KeyActionHandlers & { children: ReactNode }) {
  const { onAdd, onRename, onRemove, children } = props;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [isOpen, setOpen] = useState(false);
  // Kept while the menu closes, so it doesn't change under its exit.
  const [menu, setMenu] = useState<{ target: KeyTarget; x: number; y: number }>();

  const open = useCallback<Opener>((target, e) => {
    let { clientX: x, clientY: y } = e;
    // From the keyboard there is no pointer: below the row instead.
    if (x === 0 && y === 0) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      x = rect.left + 12;
      y = rect.bottom;
    }
    setMenu({ target, x, y });
    setOpen(true);
  }, []);

  const target = menu?.target;
  const path = target?.path ?? "";
  const parent = parentOf(path);
  const isKey = target?.kind === "key";

  const onAction = (id: string | number) => {
    if (id === "copy") void navigator.clipboard?.writeText(path);
    else if (id === "add-in") onAdd(path);
    else if (id === "add-beside") onAdd(parent);
    else if (id === "add-below") onAdd(path);
    else if (id === "rename") onRename(path);
    else if (id === "remove") onRemove(path);
  };

  return (
    <KeyMenuContext value={open}>
      {children}
      <span ref={anchorRef} aria-hidden className="pointer-events-none fixed size-0" style={{ left: menu?.x ?? 0, top: menu?.y ?? 0 }} />
      <Dropdown isOpen={isOpen} onOpenChange={setOpen}>
        <Dropdown.Popover triggerRef={anchorRef} placement="bottom start" offset={2} className="min-w-56">
          <Dropdown.Menu aria-label={path || m["grid.root_level"]()} onAction={onAction}>
            {/* The root level is no path: nothing to copy, rename or delete. */}
            {path !== "" && (
              <Dropdown.Item id="copy" textValue={m["menu.copy"]()}>
                <Copy className="size-3.5 shrink-0 text-muted" />
                <div className="min-w-0">
                  <Label>{isKey ? m["menu.copy"]() : m["menu.copy_path"]()}</Label>
                  <p className="truncate font-mono text-xs text-muted">{path}</p>
                </div>
              </Dropdown.Item>
            )}
            {isKey ? (
              <>
                <Dropdown.Item id="add-beside" textValue={m["menu.add_beside"]()}>
                  <Plus className="size-3.5 shrink-0 text-muted" />
                  <div className="min-w-0">
                    <Label>{m["menu.add_beside"]()}</Label>
                    <p className="truncate font-mono text-xs text-muted">{parent ? `${parent}.…` : "…"}</p>
                  </div>
                </Dropdown.Item>
                <Dropdown.Item id="add-below" textValue={m["menu.add_below"]()}>
                  <Plus className="size-3.5 shrink-0 text-muted" />
                  <div className="min-w-0">
                    <Label>{m["menu.add_below"]()}</Label>
                    <p className="truncate font-mono text-xs text-muted">{`${path}.…`}</p>
                  </div>
                </Dropdown.Item>
              </>
            ) : (
              <Dropdown.Item id="add-in" textValue={m["menu.add_in"]()}>
                <Plus className="size-3.5 shrink-0 text-muted" />
                <div className="min-w-0">
                  <Label>{m["menu.add_in"]()}</Label>
                  <p className="truncate font-mono text-xs text-muted">{path ? `${path}.…` : "…"}</p>
                </div>
              </Dropdown.Item>
            )}
            {path !== "" && (
              <Dropdown.Section aria-label={m["menu.manage"]()} className="border-t border-separator">
                <Dropdown.Item id="rename" textValue={m["manage.rename"]()}>
                  <Pencil className="size-3.5 shrink-0 text-muted" />
                  <Label>{m["manage.rename"]()}…</Label>
                </Dropdown.Item>
                <Dropdown.Item id="remove" variant="danger" textValue={m["manage.remove"]()}>
                  <Trash className="size-3.5 shrink-0" />
                  <Label>{m["manage.remove"]()}…</Label>
                </Dropdown.Item>
              </Dropdown.Section>
            )}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </KeyMenuContext>
  );
}
