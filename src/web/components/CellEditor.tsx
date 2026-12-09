import { useLayoutEffect, useRef, useState } from "react";
import { Spinner } from "@heroui/react";
import { TextSyntaxError, textToPattern, textVariables } from "../../shared/text.ts";
import { ApiError, describe, m } from "../i18n.ts";
import { variableDiff } from "../../shared/filter.ts";

export type EditorExit = "down" | "up" | "right" | "left" | "stay";

/**
 * Inline textarea for one cell. Enter saves and moves down, Tab saves and moves
 * right, Shift+Enter inserts a newline, Escape cancels, blur saves.
 */
export function CellEditor(props: {
  initial: string;
  baseVariables: string[] | undefined;
  onSave: (text: string) => Promise<void>;
  onClose: (exit: EditorExit) => void;
  label: string;
}) {
  const { initial, baseVariables, onSave, onClose, label } = props;
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const inFlight = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  // Grow with the content (field-sizing is not available everywhere yet).
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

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
      <textarea
        ref={ref}
        aria-label={label}
        value={draft}
        rows={1}
        spellCheck
        disabled={saving}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(undefined);
        }}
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
            void commit(e.shiftKey ? "left" : "right");
          }
        }}
        className="block w-full resize-none rounded-md border border-field-border-focus bg-field px-2 py-1.5 text-sm leading-relaxed text-field-foreground shadow-sm outline-none ring-2 ring-focus/30"
      />
      {saving && <Spinner size="sm" className="absolute top-1.5 right-1.5" />}
      {(error ?? syntaxError) && (
        <p className="mt-1 text-xs text-danger">{error ?? syntaxError}</p>
      )}
      {!syntaxError && diff && (diff.absent.length > 0 || diff.extra.length > 0) && (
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
