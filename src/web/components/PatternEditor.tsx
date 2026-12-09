import { useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref, type TextareaHTMLAttributes } from "react";
import { tokenize } from "../../shared/text.ts";
import { m } from "../i18n.ts";

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

type Suggest = { start: number; query: string; items: { name: string; isNew: boolean }[]; active: number };

/**
 * A textarea for message syntax that highlights what it means as you type:
 * variables, formatters, markup and mistakes, in the field itself. Typing `{`
 * suggests the key's variables. The text is the file's syntax, unchanged.
 *
 * The highlight is a layer behind a transparent textarea with the same font
 * and padding, so the caret, selection and IME behave natively.
 */
export function PatternEditor(
  props: {
    value: string;
    onValue: (value: string) => void;
    /** Variables offered when typing `{`. */
    variables: string[];
    /** Variables the base language has; others are marked. Undefined: no marking. */
    known?: string[];
    /** Box classes: border, background, ring. */
    boxClassName?: string;
    /** Padding and text size, shared by the field and its highlight. */
    sizeClassName?: string;
    ref?: Ref<HTMLTextAreaElement>;
  } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "className">,
) {
  const { value, onValue, variables, known, boxClassName = "", sizeClassName = "px-3 py-2 text-sm", ref, onKeyDown, onSelect, onBlur, ...rest } = props;
  const inner = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => inner.current as HTMLTextAreaElement, []);
  const [suggest, setSuggest] = useState<Suggest>();
  const caret = useRef<number>(undefined);

  // Grow with the content.
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (caret.current !== undefined) {
      el.setSelectionRange(caret.current, caret.current);
      caret.current = undefined;
    }
  }, [value]);

  const updateSuggest = (text: string, at: number) => {
    const before = text.slice(0, at);
    const match = /\{\$?([\p{L}\p{N}_]*)$/u.exec(before);
    // Not after an escaping backslash.
    const slashes = match ? /\\*$/.exec(before.slice(0, match.index))![0].length : 0;
    if (!match || slashes % 2 === 1) return setSuggest(undefined);
    const query = match[1]!;
    const q = query.toLowerCase();
    const names = [...new Set(variables)];
    const items = [
      ...names.filter((n) => n.toLowerCase().startsWith(q)),
      ...names.filter((n) => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q)),
    ].map((name) => ({ name, isNew: false }));
    if (query && NAME.test(query) && !names.includes(query)) items.push({ name: query, isNew: true });
    setSuggest(items.length ? { start: match.index, query, items, active: 0 } : undefined);
  };

  const insert = (name: string) => {
    const el = inner.current;
    if (!el || !suggest) return;
    const end = el.selectionStart;
    const after = value.slice(end);
    // Skip a "}" already there, and the rest of a name being retyped.
    const rest = /^[\p{L}\p{N}_]*\}?/u.exec(after)![0];
    const closes = rest.endsWith("}");
    const next = `${value.slice(0, suggest.start)}{${name}}${closes ? after.slice(rest.length) : after}`;
    caret.current = suggest.start + name.length + 2;
    setSuggest(undefined);
    onValue(next);
  };

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest && !e.nativeEvent.isComposing) {
      const count = suggest.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setSuggest({ ...suggest, active: (suggest.active + step + count) % count });
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey && !e.altKey) || e.key === "Tab") {
        e.preventDefault();
        insert(suggest.items[suggest.active]!.name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSuggest(undefined);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const shared = `${sizeClassName} whitespace-pre-wrap break-words leading-relaxed`;
  return (
    <div className={`relative rounded-md border ${boxClassName}`}>
      <div aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden text-field-foreground ${shared}`}>
        <Highlight text={value} known={known} />
        {"​"}
      </div>
      <textarea
        {...rest}
        ref={inner}
        value={value}
        spellCheck={rest.spellCheck ?? true}
        onChange={(e) => {
          onValue(e.target.value);
          updateSuggest(e.target.value, e.target.selectionStart);
        }}
        onSelect={(e) => {
          const el = e.currentTarget;
          // Only a moved caret, not the change itself (handled in onChange).
          if (suggest && (el.selectionStart < suggest.start || el.selectionStart !== el.selectionEnd)) setSuggest(undefined);
          onSelect?.(e);
        }}
        onKeyDown={keyDown}
        onBlur={(e) => {
          setSuggest(undefined);
          onBlur?.(e);
        }}
        rows={rest.rows ?? 1}
        className={`relative block w-full resize-none overflow-hidden bg-transparent text-transparent caret-field-foreground outline-none placeholder:text-muted/50 selection:bg-accent/25 ${shared}`}
      />
      {suggest && (
        <div
          role="listbox"
          aria-label={m["editor.suggest_heading"]()}
          className="absolute top-full left-0 z-40 mt-1 min-w-52 overflow-hidden rounded-lg border border-separator bg-overlay text-sm shadow-lg"
          // Keep the focus (and the draft) in the textarea.
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-muted uppercase">{m["editor.suggest_heading"]()}</div>
          {suggest.items.map((item, i) => (
            <div
              key={item.name}
              role="option"
              aria-selected={i === suggest.active}
              onMouseEnter={() => setSuggest({ ...suggest, active: i })}
              onClick={() => insert(item.name)}
              className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 ${i === suggest.active ? "bg-accent-soft text-accent-soft-foreground" : ""}`}
            >
              {item.isNew ? (
                <span className="text-muted">{m["editor.suggest_new"]({ name: "" })}</span>
              ) : null}
              <span className="font-mono">{`{${item.name}}`}</span>
            </div>
          ))}
          <div className="border-t border-separator px-2.5 py-1 text-[11px] text-muted">{m["editor.suggest_hint"]()}</div>
        </div>
      )}
    </div>
  );
}

/**
 * The highlight layer: the same characters as the field, coloured by meaning.
 * Only colours and backgrounds change; anything that changes width would put
 * the caret out of line.
 */
function Highlight(props: { text: string; known: string[] | undefined }) {
  const { text, known } = props;
  return (
    <>
      {tokenize(text).map((t) => {
        switch (t.kind) {
          case "text":
            return <span key={t.start}>{t.raw}</span>;
          case "escape":
            return (
              <span key={t.start} className="text-muted">
                {t.raw}
              </span>
            );
          case "expression": {
            const name = t.node.arg.type === "variable-reference" ? t.node.arg.name : "";
            const warn = known !== undefined && !known.includes(name);
            return (
              <span key={t.start} className={warn ? "tok tok-warn" : t.node.annotation ? "tok tok-fn" : "tok tok-var"}>
                {t.raw}
              </span>
            );
          }
          case "markup":
            return (
              <span key={t.start} className="tok tok-markup">
                {t.raw}
              </span>
            );
          case "error":
            return (
              <span key={t.start} className="tok tok-error">
                {t.raw}
              </span>
            );
        }
      })}
    </>
  );
}
