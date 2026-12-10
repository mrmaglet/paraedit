import { useLayoutEffect, useRef, useState } from "react";
import { Spinner } from "@heroui/react";
import { TextSyntaxError, textToPattern, textVariables } from "../../shared/text.ts";
import { ApiError, describe, m } from "../i18n.ts";
import { variableDiff } from "../../shared/filter.ts";
import { PatternEditor } from "./PatternEditor.tsx";

/** "next" and "prev" are Tab and Shift+Tab: along the row, then on to the next (or previous) row. */
export type EditorExit = "down" | "up" | "right" | "left" | "next" | "prev" | "stay";

/**
 * Inline editor for one cell (or one variant of it). Enter saves and moves
 * down, Tab saves and moves to the next cell (wrapping to the next row),
 * Shift+Enter inserts a newline, Escape
 * cancels, blur saves. Typing `{` suggests the key's variables. Mistakes in the
 * syntax are shown when you try to save, not while you type.
 */
export function CellEditor(props: {
  initial: string;
  /** The base language's variables: a draft without one (or with another) gets a warning. */
  baseVariables: string[] | undefined;
  /** Variables shown as known in the highlight; defaults to baseVariables. */
  known?: string[];
  /** Variables offered when typing `{`. */
  variables: string[];
  placeholder?: string;
  /** Shown above the field, e.g. which variant this is. */
  caption?: React.ReactNode;
  onSave: (text: string) => Promise<void>;
  onClose: (exit: EditorExit) => void;
  label: string;
}) {
  const { initial, baseVariables, known = baseVariables, variables, placeholder, caption, onSave, onClose, label } = props;
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [writing, setWriting] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const inFlight = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const { syntaxError, diff } = checkDraft(draft, baseVariables);

  const commit = async (exit: EditorExit) => {
    if (finished.current || inFlight.current) return;
    if (draft === initial) {
      finished.current = true;
      onClose(exit);
      return;
    }
    if (syntaxError) {
      setError(syntaxError);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    try {
      await onSave(draft);
      finished.current = true;
      onClose(exit);
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : (e as Error).message);
      inFlight.current = false;
      setSaving(false);
      ref.current?.focus();
    }
  };

  return (
    <div className="relative">
      {caption}
      <PatternEditor
        ref={ref}
        aria-label={label}
        value={draft}
        onValue={(value) => {
          setDraft(value);
          setError(undefined);
        }}
        variables={variables}
        known={known}
        onWriting={setWriting}
        aria-invalid={error && syntaxError ? true : undefined}
        placeholder={placeholder}
        disabled={saving}
        sizeClassName="px-2 py-1.5 text-sm"
        boxClassName="border-field-border-focus bg-field shadow-sm ring-2 ring-focus/30"
        onBlur={() => void commit("stay")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            finished.current = true;
            onClose("stay");
          } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void commit(e.altKey ? "stay" : "down");
          } else if (e.key === "Tab") {
            e.preventDefault();
            void commit(e.shiftKey ? "prev" : "next");
          }
        }}
      />
      {saving && <Spinner size="sm" className="absolute right-1.5 bottom-1.5" />}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      {!syntaxError && !writing && diff && (diff.absent.length > 0 || diff.extra.length > 0) && (
        <p className="mt-1 text-xs text-warning">
          {diff.absent.length > 0 && <>{m["variables.absent"]({ variables: formatVariables(diff.absent) })} </>}
          {diff.extra.length > 0 && m["variables.extra"]({ variables: formatVariables(diff.extra) })}
        </p>
      )}
    </div>
  );
}

/** A draft's syntax error, and how its variables differ from the base language's (when given). */
export function checkDraft(draft: string, baseVariables: string[] | undefined) {
  let syntaxError: string | undefined;
  try {
    textToPattern(draft);
  } catch (e) {
    syntaxError = e instanceof TextSyntaxError ? describe({ code: e.code, params: e.text ? { text: e.text } : {}, message: e.message }) : String(e);
  }
  const diff = baseVariables ? variableDiff(baseVariables, textVariables(draft)) : undefined;
  return { syntaxError, diff };
}

/** ["a", "b"] → "{a}, {b}" */
export function formatVariables(names: string[]): string {
  return names.map((v) => `{${v}}`).join(", ");
}
