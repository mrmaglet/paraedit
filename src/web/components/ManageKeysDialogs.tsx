import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AlertDialog, Button, Modal } from "@heroui/react";
import { checkKey, indexKeys, keysUnder, renamePlan } from "../../shared/create.ts";
import { ApiError, describe, m } from "../i18n.ts";
import { KeyPathField } from "./KeyPathField.tsx";
import { keyErrorText } from "./NewKeyDialog.tsx";

/** How many of the affected keys are listed before "…and N more". */
const LISTED = 6;

function KeyList(props: { keys: string[]; tone?: "danger" }) {
  const { keys, tone } = props;
  return (
    <ul className={`space-y-0.5 rounded-md bg-surface-secondary px-3 py-2 font-mono text-xs ${tone === "danger" ? "text-danger" : "text-muted"}`}>
      {keys.slice(0, LISTED).map((key) => (
        <li key={key} className="truncate" title={key}>
          {key}
        </li>
      ))}
      {keys.length > LISTED && <li className="font-sans">{m["manage.and_more"]({ count: keys.length - LISTED })}</li>}
    </ul>
  );
}

function problemText(error: unknown): string {
  return error instanceof ApiError ? describe(error) : error instanceof Error ? error.message : String(error);
}

/**
 * Gives a key or a folder (a path: the key itself, if it is one, and every key
 * below it) a new name, by moving every key under the old path to the new one.
 */
export function RenameDialog(props: {
  /** The key or folder to rename; undefined: closed. */
  path: string | undefined;
  keys: string[];
  onClose: () => void;
  onRename: (renames: { from: string; to: string }[], to: string) => Promise<void>;
}) {
  return (
    <Modal.Backdrop isOpen={props.path !== undefined} onOpenChange={(open) => !open && props.onClose()}>
      {/* At the top: when the list of changes grows, the dialog grows downwards and the field stays where it is. */}
      <Modal.Container size="md" placement="top">
        <Modal.Dialog className="sm:max-w-xl">
          {/* Made anew each time it opens, so it starts from the name the path has. */}
          {props.path !== undefined && <RenameForm {...props} path={props.path} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function RenameForm(props: { path: string; keys: string[]; onClose: () => void; onRename: (renames: { from: string; to: string }[], to: string) => Promise<void> }) {
  const { path, keys, onClose, onRename } = props;
  const [name, setName] = useState(path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const moving = useMemo(() => keysUnder(path, keys), [path, keys]);
  const isFolder = moving.some((k) => k !== path);
  // What the new name is checked against: the keys that stay where they are.
  const index = useMemo(() => indexKeys(keys.filter((k) => !moving.includes(k))), [keys, moving]);
  const check = useMemo(() => checkKey(name, index), [name, index]);
  const unchanged = name === path;
  // A name taken by a key is the only thing in the way of a folder too; a folder with that name is merged into.
  // The name it already has is where editing starts: nothing to say, only nothing to save yet.
  const problem = unchanged ? undefined : keyErrorText(check);
  const plan = useMemo(() => (check.error || unchanged ? [] : renamePlan(path, name, keys)), [check.error, unchanged, path, name, keys]);

  const submit = async () => {
    if (problem || unchanged || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onRename(plan, name);
    } catch (e) {
      setError(problemText(e));
      setBusy(false);
    }
  };

  return (
    <>
      <Modal.CloseTrigger />
      <Modal.Header>
        <Modal.Heading>{isFolder && !keys.includes(path) ? m["manage.rename_folder_title"]() : m["manage.rename_key_title"]()}</Modal.Heading>
      </Modal.Header>
      <Modal.Body className="space-y-3 text-sm">
        <p className="text-muted">{isFolder ? m["manage.rename_folder_text"]() : m["manage.rename_key_text"]({ path })}</p>
        <KeyPathField
          label={m["manage.new_name"]()}
          value={name}
          onValue={setName}
          index={index}
          placeholder={m["manage.new_name_placeholder"]()}
          invalid={!!problem}
          onEnter={() => void submit()}
          autoFocus
          describedBy="rename-problem"
        />
        <p id="rename-problem" role={problem ? "alert" : undefined} className="min-h-5 text-xs text-danger">
          {problem}
        </p>
        <RenamePreview path={path} name={name} count={moving.length} plan={plan} />
        {error && (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger-soft-foreground">
            {error}
          </p>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" isDisabled={busy} onPress={onClose}>
          {m["manage.cancel"]()}
        </Button>
        <Button isDisabled={!!problem || unchanged || busy} onPress={() => void submit()}>
          {m["manage.rename_submit"]()}
        </Button>
      </Modal.Footer>
    </>
  );
}

/** Height of a row in the list of changes, in px (text-xs, leading-6). */
const ROW = 24;
/** The list's padding, top and bottom together. */
const PAD = 12;
/** Rows the list grows to on its own; past that it scrolls, or is dragged taller. */
const AUTO_ROWS = 8;

/**
 * The keys that get a new name, old → new, in a zone of their own below the
 * field. One row high until there is a name to show; then it grows (animated)
 * to fit up to AUTO_ROWS keys, and can be dragged taller (or shorter) by its
 * bottom edge.
 */
function RenamePreview(props: { path: string; name: string; count: number; plan: { from: string; to: string }[] }) {
  const { path, name, count, plan } = props;
  const listRef = useRef<HTMLDivElement>(null);
  /** Chosen by dragging; from then on the list keeps it. */
  const [chosen, setChosen] = useState<number>();
  const [dragging, setDragging] = useState(false);
  // Once it has grown it stays grown: a name that is invalid for a keystroke doesn't make it shrink and grow again.
  const [grown, setGrown] = useState(false);
  if (plan.length > 0 && !grown) setGrown(true);
  const auto = Math.min(grown ? count : 1, AUTO_ROWS) * ROW + PAD;
  const height = chosen ?? auto;
  const min = ROW + PAD;
  const max = () => Math.max(min, Math.round(window.innerHeight * 0.6));
  const clamp = (h: number) => Math.min(Math.max(h, min), max());

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = listRef.current?.offsetHeight ?? height;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: globalThis.PointerEvent) => setChosen(clamp(startH + ev.clientY - startY));
    const up = () => {
      setDragging(false);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" ? ROW : e.key === "ArrowUp" ? -ROW : 0;
    if (!step) return;
    e.preventDefault();
    setChosen(clamp(height + step));
  };

  return (
    <section aria-label={m["manage.changes_heading"]()} className="mt-5 overflow-hidden rounded-lg border border-separator bg-surface-secondary">
      <header className="flex items-center gap-2 border-b border-separator px-3 py-1.5">
        <span className="text-xs font-medium text-muted">{m["manage.changes_heading"]()}</span>
        <span className="rounded-full bg-default px-1.5 text-[11px] font-medium text-muted tabular-nums">{count}</span>
      </header>
      <div
        ref={listRef}
        className={`overflow-y-auto px-3 py-1.5 font-mono text-xs leading-6 ${dragging ? "" : "transition-[height] duration-200 ease-out motion-reduce:transition-none"}`}
        style={{ height }}
      >
        {plan.length === 0 ? (
          <p className="truncate font-sans text-muted">{m["manage.changes_empty"]()}</p>
        ) : (
          <ul aria-live="polite" className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-2">
            {plan.map((r) => (
              <li key={r.from} className="contents">
                <span className="truncate text-muted" title={r.from}>
                  {r.from}
                </span>
                <span className="text-muted" aria-hidden>
                  →
                </span>
                {/* The part that changes stands out; what follows it below a folder stays as it was. */}
                <span className="truncate text-foreground" title={r.to}>
                  <span className="text-accent">{name}</span>
                  {r.from.slice(path.length)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={m["manage.changes_resize"]()}
        aria-valuemin={min}
        aria-valuenow={height}
        tabIndex={0}
        title={m["manage.changes_resize"]()}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={() => setChosen(undefined)}
        className="group flex h-3 cursor-row-resize touch-none items-center justify-center border-t border-separator outline-none hover:bg-default focus-visible:bg-default"
      >
        <span className="h-1 w-8 rounded-full bg-separator group-hover:bg-muted group-focus-visible:bg-accent" />
      </div>
    </section>
  );
}

/** Asks before deleting a key, or a folder with every key below it. */
export function RemoveDialog(props: {
  /** The key or folder to delete; undefined: closed. */
  path: string | undefined;
  keys: string[];
  onClose: () => void;
  onRemove: (keys: string[]) => Promise<void>;
}) {
  const { path, keys, onClose, onRemove } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Kept while the dialog fades out, so it doesn't empty first.
  const [shown, setShown] = useState<string>();
  if (path !== undefined && path !== shown) {
    setShown(path);
    setError(undefined);
  }
  const target = path ?? shown ?? "";
  const doomed = useMemo(() => keysUnder(target, keys), [target, keys]);
  const isKey = keys.includes(target);
  const below = doomed.length - (isKey ? 1 : 0);

  const confirm = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onRemove(doomed);
    } catch (e) {
      setError(problemText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog.Backdrop isOpen={path !== undefined} onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-md">
          <AlertDialog.Header>
            <AlertDialog.Icon status="danger" />
            <AlertDialog.Heading>{m["manage.remove_title"]({ path: target })}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="space-y-3 text-sm">
            <p>{isKey ? m["manage.remove_key_text"]() : m["manage.remove_folder_text"]()}</p>
            {isKey && below > 0 && <p>{m["manage.remove_with_below"]()}</p>}
            <p className="text-xs text-muted">{m["manage.remove_count"]({ count: doomed.length })}</p>
            <KeyList keys={doomed} tone="danger" />
            {error && (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger-soft-foreground">
                {error}
              </p>
            )}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" isDisabled={busy} onPress={onClose}>
              {m["manage.cancel"]()}
            </Button>
            <Button variant="danger" isDisabled={busy || doomed.length === 0} onPress={() => void confirm()}>
              {m["manage.remove_submit"]()}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
