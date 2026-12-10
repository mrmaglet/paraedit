import { useId, useState } from "react";
import { m } from "../i18n.ts";

/** A list of short values: type one and press Enter (or comma); Backspace takes back the last. */
export function ChipInput(props: {
  label: string;
  hint: string;
  values: string[];
  onValues: (values: string[]) => void;
  /** The value as it is kept, or undefined if it can't be used. */
  parse: (text: string) => string | undefined;
  /** Why `parse` refuses a value. */
  error: string;
  placeholder: string;
  inputMode?: "numeric" | "text";
  invalid?: boolean;
}) {
  const { label, hint, values, onValues, parse, error, placeholder, inputMode = "text", invalid } = props;
  const id = useId();
  const [text, setText] = useState("");
  const [refused, setRefused] = useState(false);

  /** Adds what is typed; a pasted or typed comma separates several. */
  const add = (input: string) => {
    const parts = input.split(",").map((p) => p.trim()).filter(Boolean);
    const parsed = parts.map(parse);
    const good = parsed.filter((p): p is string => p !== undefined);
    const bad = parts.filter((_, i) => parsed[i] === undefined);
    const next = [...new Set([...values, ...good])];
    if (next.length !== values.length) onValues(next);
    setText(bad.join(", "));
    setRefused(bad.length > 0);
  };

  return (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="mb-0.5 block text-[11px] text-muted">
        {label}
      </label>
      <div
        className={`flex min-h-8 flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 focus-within:border-focus focus-within:ring-2 focus-within:ring-focus/30 ${
          refused || invalid ? "border-danger/60" : "border-separator"
        }`}
      >
        {values.map((v) => (
          <span key={v} className="inline-flex items-center gap-0.5 rounded-full bg-accent-soft py-0.5 pr-0.5 pl-2 font-mono text-xs text-accent-soft-foreground">
            {v}
            <button
              type="button"
              onClick={() => onValues(values.filter((x) => x !== v))}
              aria-label={m["create.chip_remove"]({ value: v })}
              className="grid size-4 place-items-center rounded-full hover:bg-default"
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          onChange={(e) => {
            setRefused(false);
            if (e.target.value.includes(",")) add(e.target.value);
            else setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              add(text);
            } else if (e.key === "Backspace" && text === "" && values.length) {
              onValues(values.slice(0, -1));
            }
          }}
          onBlur={() => text.trim() && add(text)}
          inputMode={inputMode}
          placeholder={values.length ? "" : placeholder}
          aria-describedby={`${id}-hint`}
          aria-invalid={refused || invalid || undefined}
          spellCheck={false}
          autoComplete="off"
          className="h-6 min-w-20 flex-1 bg-transparent px-1 font-mono text-sm outline-none"
        />
      </div>
      <p id={`${id}-hint`} className={`mt-0.5 text-[11px] ${refused ? "text-danger" : "text-muted"}`}>
        {refused ? error : hint}
      </p>
    </div>
  );
}
