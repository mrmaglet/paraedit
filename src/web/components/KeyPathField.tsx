import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { normalizeKey, suggestFolders, type KeyCheck, type KeyIndex } from "../../shared/create.ts";
import { m } from "../i18n.ts";
import { ChevronRight, Folder } from "./icons.tsx";
import { inputClass } from "./FormatEditor.tsx";

/**
 * A dotted path typed as text, with the project's folders suggested level by
 * level: picking one adds its dot and goes on to what is inside it.
 */
export function KeyPathField(props: {
  label: string;
  value: string;
  onValue: (value: string) => void;
  index: KeyIndex;
  placeholder: string;
  invalid: boolean;
  /** Enter, when no suggestion is chosen. */
  onEnter?: () => void;
  autoFocus?: boolean;
  describedBy?: string;
  ref?: Ref<HTMLInputElement>;
}) {
  const { label, value, onValue, index, placeholder, invalid, onEnter, autoFocus, describedBy, ref } = props;
  const id = useId();
  const [open, setOpen] = useState(false);
  /** The chosen suggestion; -1 until the arrow keys pick one, so Enter doesn't take what wasn't asked for. */
  const [active, setActive] = useState(-1);
  const items = open ? suggestFolders(value, index).filter((f) => f !== value) : [];
  const own = useRef<HTMLInputElement>(null);

  const pick = (folder: string) => {
    onValue(`${folder}.`);
    setActive(-1);
    setOpen(true);
    own.current?.focus();
  };

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (items.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a === -1 ? (step === 1 ? 0 : items.length - 1) : (a + step + items.length) % items.length));
    } else if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && !e.ctrlKey && !e.metaKey && items[active]) {
      e.preventDefault();
      pick(items[active]);
    } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      setOpen(false);
      onEnter?.();
    } else if (e.key === "Escape" && items.length > 0) {
      // Only the list, not the dialog.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className="relative">
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        ref={(el) => {
          own.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        role="combobox"
        aria-expanded={items.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={items[active] ? `${id}-${active}` : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        value={value}
        autoFocus={autoFocus}
        // The caret goes after the folder, where the name is typed.
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onChange={(e) => {
          onValue(normalizeKey(e.target.value));
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={keyDown}
        onBlur={() => setOpen(false)}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        className={`${inputClass} h-10 px-3 font-mono ${invalid ? "border-danger/60" : ""}`}
      />
      {items.length > 0 && (
        <div
          // Keep the focus in the field.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute top-full left-0 z-40 mt-1 w-full max-w-md overflow-hidden rounded-lg border border-separator bg-overlay text-sm shadow-lg"
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-muted uppercase">{m["create.folders"]()}</div>
          <div id={`${id}-list`} role="listbox" aria-label={m["create.folders"]()}>
            {items.map((folder, i) => (
              <div
                key={folder}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(-1)}
                onClick={() => pick(folder)}
                className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 ${i === active ? "bg-accent-soft text-accent-soft-foreground" : ""}`}
              >
                <Folder className="size-3.5 shrink-0 text-muted" />
                <span className="truncate font-mono">{folder}</span>
                <span className="ml-auto text-xs text-muted tabular-nums">{index.folders.get(folder)}</span>
              </div>
            ))}
          </div>
          <div className="border-t border-separator px-2.5 py-1 text-[11px] text-muted">{m["create.folders_hint"]()}</div>
        </div>
      )}
    </div>
  );
}

/** The path as the levels it makes in the file: "exempel › shop › campaign (new) › title". */
export function Levels(props: { check: KeyCheck; keyLast: boolean; children?: ReactNode }) {
  const levels = props.check.levels.filter((l) => l.name !== "");
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs">
      {levels.map((level, i) => {
        // A trailing dot: the last name is a folder, and the key has no name yet.
        const isKey = props.keyLast && i === props.check.levels.length - 1;
        return (
          <li key={level.path} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="size-3 text-muted" />}
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                isKey ? "bg-accent-soft font-medium text-accent-soft-foreground" : level.exists ? "bg-default text-muted" : "border border-dashed border-accent/60"
              }`}
            >
              {!isKey && <Folder className="size-3 shrink-0" />}
              <span className="font-mono">{level.name}</span>
              {isKey ? <span className="opacity-70">{m["create.level_key"]()}</span> : !level.exists && <span className="text-accent">{m["create.level_new"]()}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
