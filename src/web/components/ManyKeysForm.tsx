import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { Button, Kbd, Spinner } from "@heroui/react";
import { checkKey, keyFromText, nearestSource, normalizeKey, parsePaste, toCreate } from "../../shared/create.ts";
import { plainDraft } from "../../shared/message.ts";
import { textVariables } from "../../shared/text.ts";
import { ApiError, describe, languageName, m } from "../i18n.ts";
import { checkDraft } from "./CellEditor.tsx";
import { inputClass } from "./FormatEditor.tsx";
import { Flag } from "./Flag.tsx";
import { KeyPathField, Levels } from "./KeyPathField.tsx";
import { FormShell, keyErrorText, SourceSelect, type CreateFormProps } from "./NewKeyDialog.tsx";
import { PatternEditor } from "./PatternEditor.tsx";

type Row = { id: number; key: string; texts: Record<string, string> };

let nextId = 0;
const emptyRow = (): Row => ({ id: nextId++, key: "", texts: {} });
const isEmpty = (row: Row) => row.key.trim() === "" && Object.values(row.texts).every((t) => t.trim() === "");
/** There is always an empty row last, to go on in. */
const withLast = (rows: Row[]) => (rows.length && isEmpty(rows.at(-1)!) ? rows : [...rows, emptyRow()]);

/**
 * Several keys with plain texts, as a small spreadsheet: a row per key, a
 * column per language. Rows copied from a spreadsheet can be pasted anywhere.
 */
export function ManyKeysForm(props: CreateFormProps) {
  const { catalog, index, initial, onCreate, onDone, onCancel, onDirty, hidden } = props;
  const { baseLocale } = catalog;
  const [folder, setFolder] = useState(() => initial.slice(0, initial.lastIndexOf(".") + 1));
  const [rows, setRows] = useState<Row[]>(() => [emptyRow(), emptyRow(), emptyRow()]);
  const [sourceChoice, setSource] = useState<string>();
  const [attempted, setAttempted] = useState(false);
  /** The text being typed in ("row:locale"): what is wrong there is said when it is left. */
  const [typing, setTyping] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const bodyRef = useRef<HTMLDivElement>(null);
  // A hidden language that was pasted is shown too, so nothing is written unseen.
  const locales = [...props.locales, ...catalog.locales.filter((l) => !props.locales.includes(l) && rows.some((r) => r.texts[l]?.trim()))];

  const dirty = rows.some((r) => !isEmpty(r));
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const path = folder.replace(/\.$/, "");
  const prefix = path ? `${path}.` : "";
  const folderCheck = useMemo(() => checkKey(path, index), [path, index]);
  const folderError = path !== "" && folderCheck.error && folderCheck.error.code !== "exists" ? keyErrorText(folderCheck) : undefined;
  const source = sourceChoice ?? nearestSource(`${prefix}x`, catalog.entries) ?? catalog.patterns[0];

  // Each row's whole key and what is wrong with it.
  const checked = useMemo(() => {
    const full = rows.map((row) => {
      if (isEmpty(row)) return undefined;
      // Without a key of its own: one from the base language's text, or from any other.
      const text = row.texts[baseLocale]?.trim() ? row.texts[baseLocale] : Object.values(row.texts).find((t) => t.trim());
      const name = row.key.trim() || keyFromText(text ?? "");
      return name ? `${prefix}${name}` : "";
    });
    const counts = new Map<string, number>();
    for (const key of full) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    return rows.map((row, i) => {
      const key = full[i];
      if (key === undefined) return undefined;
      const keyError = keyErrorText(checkKey(key, index)) ?? ((counts.get(key) ?? 0) > 1 ? m["create.error_twice"]() : undefined);
      const textErrors = Object.fromEntries(Object.entries(row.texts).flatMap(([l, t]) => (checkDraft(t, undefined).syntaxError ? [[l, checkDraft(t, undefined).syntaxError!]] : [])));
      return { key, keyError, textErrors };
    });
  }, [rows, prefix, index, baseLocale]);
  const ready = checked.filter((c) => c !== undefined);
  const broken = ready.some((c) => c.keyError || Object.keys(c.textErrors).length);

  const columns = ["key", ...locales];
  const setCell = (id: number, column: string, value: string) => {
    setError(undefined);
    setRows((current) =>
      withLast(current.map((r) => (r.id !== id ? r : column === "key" ? { ...r, key: normalizeKey(value) } : { ...r, texts: { ...r.texts, [column]: value } }))),
    );
  };

  /** Fills rows and columns from the cell pasted into, like a spreadsheet. */
  const paste = (rowIndex: number, column: string) => (e: ClipboardEvent) => {
    const cells = parsePaste(e.clipboardData.getData("text/plain"));
    if (!cells) return;
    e.preventDefault();
    let order = columns.slice(columns.indexOf(column));
    // A header row ("key, sv, en") says which column is which.
    const header = cells[0]!.map((c) => c.trim());
    const known = header.slice(1).map((c) => catalog.locales.find((l) => l.toLowerCase() === c.toLowerCase()));
    let data = cells;
    if (column === "key" && known.length > 0 && known.every((l) => l !== undefined)) {
      order = ["key", ...known];
      data = cells.slice(1);
    }
    setRows((current) => {
      const next = [...current];
      data.forEach((values, i) => {
        const at = rowIndex + i;
        const row = next[at] ?? emptyRow();
        const texts = { ...row.texts };
        let key = row.key;
        values.forEach((value, j) => {
          const target = order[j];
          if (target === "key") key = normalizeKey(value.trim());
          else if (target) texts[target] = value;
        });
        next[at] = { ...row, key, texts };
      });
      return withLast(next);
    });
  };

  const focusCell = (rowIndex: number, column: string) =>
    requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(`[data-row="${rowIndex}"] [data-cell="${CSS.escape(column)}"] :is(input, textarea)`)?.focus());

  /** Enter goes down, like in the table. */
  const keyDown = (rowIndex: number, column: string) => (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (rowIndex === rows.length - 1) setRows((current) => [...current, emptyRow()]);
    focusCell(rowIndex + 1, column);
  };

  const submit = async () => {
    if (busy) return;
    setAttempted(true);
    setTyping(undefined);
    if (folderError) return setError(folderError);
    if (ready.length === 0) return setError(m["create.many_empty"]());
    if (broken) {
      requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>('[data-row] [aria-invalid="true"]')?.focus());
      return setError(m["create.many_fix"]());
    }
    setBusy(true);
    setError(undefined);
    try {
      const keys = rows.flatMap((row, i) => {
        const c = checked[i];
        if (!c) return [];
        const messages = Object.fromEntries(Object.entries(row.texts).map(([l, t]) => [l, plainDraft(t)]));
        return [toCreate(c.key, { declarations: [], messages }, baseLocale)];
      });
      await onCreate({ keys, ...(catalog.patterns.length > 1 && source ? { source } : {}) });
      onDone(keys.map((k) => k.key));
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const grid = { gridTemplateColumns: `minmax(11rem, 1fr) repeat(${locales.length}, minmax(13rem, 1.4fr)) 1.75rem` };
  return (
    <FormShell
      hidden={hidden}
      bodyRef={bodyRef}
      onSubmit={() => void submit()}
      footer={
        <>
          {error && (
            <p role="alert" className="mr-auto text-sm text-danger">
              {error}
            </p>
          )}
          <Button variant="ghost" onPress={onCancel}>
            {m["create.cancel"]()}
          </Button>
          <Button isDisabled={busy} onPress={() => void submit()}>
            {busy && <Spinner size="sm" color="current" />}
            {ready.length ? m["create.submit_many"]({ count: ready.length }) : m["create.submit"]()}
            <Kbd className="ml-1 hidden sm:inline-flex">
              <Kbd.Content>Ctrl+Enter</Kbd.Content>
            </Kbd>
          </Button>
        </>
      }
    >
      <section>
        <KeyPathField
          label={m["create.folder_label"]()}
          value={folder}
          onValue={setFolder}
          index={index}
          placeholder={m["create.folder_placeholder"]()}
          invalid={folderError !== undefined}
          onEnter={() => focusCell(0, "key")}
        />
        <div className="mt-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs">
          {folderError ? <p className="text-danger">{folderError}</p> : path ? <Levels check={folderCheck} keyLast={false} /> : <p className="text-muted">{m["create.folder_hint"]()}</p>}
          {catalog.patterns.length > 1 && source && <SourceSelect patterns={catalog.patterns} value={source} onChange={setSource} />}
        </div>
      </section>

      <section>
        <p className="mb-2 text-xs text-muted">
          {m["create.many_intro"]()} {m["create.many_variants"]()}
        </p>
        {/* Room below the last row for the list of variables. */}
        <div className="overflow-x-auto pb-36">
          <div className="min-w-fit">
            <div className="grid gap-1.5 px-0.5 pb-1 text-xs font-medium text-muted" style={grid}>
              <span>{m["create.many_key"]()}</span>
              {locales.map((l) => (
                <span key={l} className="flex items-center gap-1.5" title={languageName(l)}>
                  <Flag locale={l} />
                  <span className="font-mono text-foreground">{l}</span>
                  {l === baseLocale && m["grid.base"]()}
                </span>
              ))}
            </div>
            {rows.map((row, i) => {
              const c = checked[i];
              // An existing or repeated key is said at once; a missing one when you try to create.
              const keyError = c?.keyError && (attempted || c.key !== "") ? c.keyError : undefined;
              const variables = [...new Set(Object.values(row.texts).flatMap(textVariables))];
              return (
                <div key={row.id} data-row={i} className="group grid items-start gap-1.5 p-0.5" style={grid}>
                  <div data-cell="key">
                    <input
                      value={row.key}
                      onChange={(e) => setCell(row.id, "key", e.target.value)}
                      onKeyDown={keyDown(i, "key")}
                      onPaste={paste(i, "key")}
                      placeholder={c && !row.key ? c.key.slice(prefix.length) : ""}
                      aria-label={`${m["create.many_key"]()} ${i + 1}`}
                      aria-invalid={keyError ? true : undefined}
                      spellCheck={false}
                      autoComplete="off"
                      className={`${inputClass} h-[34px] font-mono text-[13px] ${keyError ? "border-danger/60" : ""}`}
                    />
                    {keyError && <p className="mt-0.5 text-[11px] text-danger">{keyError}</p>}
                  </div>
                  {locales.map((l) => {
                    const textError = typing === `${row.id}:${l}` ? undefined : c?.textErrors[l];
                    return (
                      <div key={l} data-cell={l} className="min-w-0">
                        <PatternEditor
                          value={row.texts[l] ?? ""}
                          onValue={(text) => {
                            setTyping(`${row.id}:${l}`);
                            setCell(row.id, l, text);
                          }}
                          onBlur={() => setTyping(undefined)}
                          variables={variables}
                          lang={l}
                          aria-label={`${languageName(l)} ${i + 1}`}
                          aria-invalid={textError ? true : undefined}
                          onKeyDown={keyDown(i, l)}
                          onPaste={paste(i, l)}
                          sizeClassName="px-2 py-1 text-sm"
                          boxClassName={`bg-field focus-within:border-field-border-focus focus-within:ring-2 focus-within:ring-focus/30 ${textError ? "border-danger/60" : "border-separator"}`}
                        />
                        {textError && <p className="mt-0.5 text-[11px] text-danger">{textError}</p>}
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setRows((current) => withLast(current.filter((r) => r.id !== row.id)))}
                    title={m["create.many_remove"]()}
                    aria-label={m["create.many_remove"]()}
                    className={`mt-1 grid size-6 place-items-center rounded text-muted hover:bg-default hover:text-danger ${c ? "" : "invisible"}`}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </FormShell>
  );
}
