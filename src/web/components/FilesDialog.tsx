import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AlertDialog, Button, Checkbox, Input, Label, Modal, Spinner, TextField } from "@heroui/react";
import type { Setup, SetupAction } from "../../shared/types.ts";
import { changeSetup, fetchSetup } from "../api.ts";
import { ApiError, describe, languageName, m } from "../i18n.ts";
import { Flag } from "./Flag.tsx";
import { Check, Folder, Warning } from "./icons.tsx";

const PLACEHOLDER = "{locale}";

/**
 * Linked message files: where they are, how they must be named, suggestions
 * for files to link, and the project's languages. Changes are written to
 * project.inlang/settings.json; the table reloads by itself.
 */
export function FilesDialog(props: { isOpen: boolean; onOpenChange: (open: boolean) => void }) {
  const { isOpen, onOpenChange } = props;
  const [setup, setSetup] = useState<Setup>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pattern, setPattern] = useState("");
  const [locale, setLocale] = useState("");
  /** The language waiting for "are you sure?", and whether to delete its files. */
  const [removing, setRemoving] = useState<string>();
  const [deleteFiles, setDeleteFiles] = useState(true);

  useEffect(() => {
    if (!isOpen) return;
    setError(undefined);
    fetchSetup().then(setSetup, (e: unknown) => setError(e instanceof ApiError ? describe(e) : String(e)));
  }, [isOpen]);

  const run = async (action: SetupAction): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      setSetup(await changeSetup(action));
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? describe(e) : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitPattern = async (e: FormEvent) => {
    e.preventDefault();
    if (pattern.trim() && (await run({ action: "add_pattern", pattern }))) setPattern("");
  };
  const confirmRemove = async () => {
    if (removing && (await run({ action: "remove_locale", locale: removing, deleteFiles }))) setRemoving(undefined);
  };
  const askRemove = (l: string) => {
    setDeleteFiles(true);
    setRemoving(l);
  };

  const submitLocale = async (e: FormEvent) => {
    e.preventDefault();
    if (locale.trim() && (await run({ action: "add_locale", locale }))) setLocale("");
  };

  const preview = setup && pattern.includes(PLACEHOLDER) ? setup.locales.map((l) => pattern.trim().replaceAll(PLACEHOLDER, l)) : [];
  const several = (setup?.patterns.length ?? 0) > 1;

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="sm:max-w-3xl">
          <Modal.CloseTrigger />
          <Modal.Header>
            <Modal.Heading>{m["files.title"]()}</Modal.Heading>
            {setup && (
              <p className="text-sm text-muted">
                {m["files.intro"]({ settings: shortPath(setup.root, setup.settingsFile) })}
              </p>
            )}
          </Modal.Header>
          <Modal.Body className="space-y-6 text-sm">
            {!setup ? (
              <div className="grid place-items-center py-10">{error ? <p className="text-danger">{error}</p> : <Spinner />}</div>
            ) : (
              <>
                <Section title={m["files.naming_heading"]()}>
                  <div className="space-y-1.5 rounded-lg bg-surface-secondary p-3 text-[13px] leading-relaxed">
                    <p>
                      {m["files.naming_text"]({
                        placeholder: PLACEHOLDER,
                        example: "./messages/{locale}.json",
                        example_sv: "messages/sv.json",
                        example_en: "messages/en.json",
                      })}
                    </p>
                    <p className="text-muted">{m["files.naming_rules"]({ placeholder: PLACEHOLDER, root: setup.root })}</p>
                    <ul className="flex flex-wrap gap-x-4 gap-y-1 pt-1 font-mono text-xs">
                      <li>./messages/{PLACEHOLDER}.json</li>
                      <li>./src/lib/i18n/{PLACEHOLDER}.json</li>
                      <li>./locales/{PLACEHOLDER}/common.json</li>
                      <li>../shared/messages/{PLACEHOLDER}.json</li>
                    </ul>
                  </div>
                </Section>

                {error && (
                  <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger-soft-foreground">
                    {error}
                  </p>
                )}

                <Section title={m["files.linked_heading"]()}>
                  {several && (
                    <p className="mb-2 flex gap-1.5 text-xs text-muted">
                      <Warning className="mt-px size-3.5 shrink-0" />
                      {m["files.several_note"]()}
                    </p>
                  )}
                  <div className="space-y-3">
                    {setup.patterns.map(({ pattern: p, files }) => (
                      <div key={p} className="rounded-lg border border-separator">
                        <div className="flex items-center gap-2 border-b border-separator px-3 py-2">
                          <Folder className="size-3.5 text-muted" />
                          <code className="font-mono text-[13px]">{p}</code>
                          {several && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="ml-auto"
                              isDisabled={busy}
                              onPress={() => void run({ action: "remove_pattern", pattern: p })}
                            >
                              <span title={m["files.unlink_hint"]()}>{m["files.unlink"]()}</span>
                            </Button>
                          )}
                        </div>
                        <ul className="divide-y divide-separator">
                          {files.map((file) => (
                            <li key={file.locale} className="flex items-center gap-2 px-3 py-1.5">
                              <Flag locale={file.locale} />
                              <span className="w-14 font-mono text-xs">{file.locale}</span>
                              <span className={`min-w-0 flex-1 truncate font-mono text-xs ${file.exists ? "" : "text-muted"}`} title={file.path}>
                                {file.path}
                              </span>
                              {file.exists ? (
                                file.keys === undefined ? (
                                  <span className="text-xs text-danger">{m["files.invalid_json"]()}</span>
                                ) : (
                                  <span className="flex items-center gap-1 text-xs text-muted tabular-nums">
                                    <Check className="size-3 text-success" />
                                    {m["files.keys"]({ count: file.keys })}
                                  </span>
                                )
                              ) : (
                                <>
                                  <span className="text-xs text-warning">{m["files.not_created"]()}</span>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    isDisabled={busy}
                                    onPress={() => void run({ action: "create_file", pattern: p, locale: file.locale })}
                                  >
                                    {m["files.create"]()}
                                  </Button>
                                </>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </Section>

                <Section title={m["files.add_heading"]()}>
                  <form onSubmit={(e) => void submitPattern(e)} className="flex items-end gap-2">
                    <TextField className="flex-1" value={pattern} onChange={setPattern} isDisabled={busy}>
                      <Label>{m["files.pattern_label"]()}</Label>
                      <Input className="font-mono" placeholder="./src/lib/i18n/{locale}.json" />
                    </TextField>
                    <Button type="submit" isDisabled={busy || !pattern.trim()}>
                      {m["files.link"]()}
                    </Button>
                  </form>
                  {preview.length > 0 && (
                    <p className="mt-1.5 text-xs text-muted">
                      {m["files.preview"]()}: <span className="font-mono">{preview.join(", ")}</span>
                    </p>
                  )}

                  <h4 className="mt-4 mb-1.5 text-xs font-medium text-muted">{m["files.suggestions_heading"]()}</h4>
                  {setup.suggestions.length === 0 ? (
                    <p className="text-xs text-muted">{m["files.suggestions_none"]()}</p>
                  ) : (
                    <ul className="space-y-1">
                      {setup.suggestions.map((s) => (
                        <li key={s.pattern} className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-default">
                          <code className="min-w-0 flex-1 truncate font-mono text-xs" title={s.pattern}>
                            {s.pattern}
                          </code>
                          <span className="flex items-center gap-1 text-xs text-muted" title={m["files.found"]({ locales: s.found.join(", ") })}>
                            {s.found.slice(0, 6).map((l) => (
                              <Flag key={l} locale={l} />
                            ))}
                            <span className="ml-0.5 font-mono">{s.found.join(" ")}</span>
                          </span>
                          <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void run({ action: "add_pattern", pattern: s.pattern })}>
                            {m["files.link"]()}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>

                <Section title={m["files.languages_heading"]()}>
                  <ul className="mb-3 flex flex-wrap gap-1.5">
                    {setup.locales.map((l) => {
                      const isBase = l === setup.baseLocale;
                      return (
                        <li key={l} className="flex items-center gap-1.5 rounded-full border border-separator py-0.5 pr-1 pl-2 text-xs">
                          <Flag locale={l} />
                          <span>{safeLanguageName(l)}</span>
                          <span className="font-mono text-muted">{l}</span>
                          {isBase ? (
                            <span className="px-1 text-muted">· {m["grid.base"]()}</span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              className="grid size-4 place-items-center rounded-full text-muted hover:bg-danger-soft hover:text-danger"
                              aria-label={m["files.remove_locale"]({ language: l })}
                              title={`${m["files.remove_locale"]({ language: l })}. ${m["files.remove_locale_hint"]()}`}
                              onClick={() => askRemove(l)}
                            >
                              ×
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <form onSubmit={(e) => void submitLocale(e)} className="flex items-end gap-2">
                    <TextField className="w-56" value={locale} onChange={setLocale} isDisabled={busy}>
                      <Label>{m["files.locale_label"]()}</Label>
                      <Input className="font-mono" placeholder={m["files.locale_placeholder"]()} />
                    </TextField>
                    <Button type="submit" variant="secondary" isDisabled={busy || !locale.trim()}>
                      {locale.trim() && <Flag locale={locale.trim()} />}
                      {m["files.add_locale"]()}
                    </Button>
                  </form>
                  <p className="mt-1.5 text-xs text-muted">{m["files.add_locale_hint"]()}</p>
                </Section>
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" slot="close">
              {m["files.close"]()}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
      {setup && (
        <RemoveLocaleDialog
          locale={removing}
          files={removing ? setup.patterns.flatMap((p) => p.files.filter((f) => f.locale === removing && f.exists).map((f) => f.path)) : []}
          deleteFiles={deleteFiles}
          onDeleteFilesChange={setDeleteFiles}
          busy={busy}
          error={error}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemoving(undefined)}
        />
      )}
    </Modal.Backdrop>
  );
}

/** "Are you sure?" before a language is removed, with the choice to delete its files. */
function RemoveLocaleDialog(props: {
  locale: string | undefined;
  files: string[];
  deleteFiles: boolean;
  onDeleteFilesChange: (value: boolean) => void;
  busy: boolean;
  error: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { locale, files, deleteFiles, busy } = props;
  const language = locale ? `${safeLanguageName(locale)} (${locale})` : "";
  return (
    <AlertDialog.Backdrop isOpen={locale !== undefined} onOpenChange={(open) => !open && !busy && props.onCancel()}>
      <AlertDialog.Container>
        <AlertDialog.Dialog className="sm:max-w-md">
          <AlertDialog.Header>
            <AlertDialog.Icon status="danger" />
            <AlertDialog.Heading>{m["files.remove_confirm_title"]({ language })}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="space-y-3 text-sm">
            <p>{m["files.remove_confirm_text"]()}</p>
            {files.length === 0 ? (
              <p className="text-muted">{m["files.remove_confirm_no_files"]()}</p>
            ) : (
              <div className="space-y-2">
                <Checkbox isSelected={deleteFiles} onChange={props.onDeleteFilesChange} isDisabled={busy}>
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>{m["files.remove_confirm_delete"]()}</Label>
                  </Checkbox.Content>
                </Checkbox>
                <ul className={`space-y-0.5 rounded-md bg-surface-secondary px-3 py-2 font-mono text-xs ${deleteFiles ? "text-danger line-through" : "text-muted"}`}>
                  {files.map((f) => (
                    <li key={f} className="truncate" title={f}>
                      {f}
                    </li>
                  ))}
                </ul>
                {!deleteFiles && <p className="text-xs text-muted">{m["files.remove_confirm_keep"]()}</p>}
              </div>
            )}
            {props.error && (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger-soft-foreground">
                {props.error}
              </p>
            )}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" isDisabled={busy} onPress={props.onCancel}>
              {m["files.cancel"]()}
            </Button>
            <Button variant="danger" isDisabled={busy} onPress={props.onConfirm}>
              {m["files.remove_confirm_button"]()}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">{props.title}</h3>
      {props.children}
    </section>
  );
}

function shortPath(root: string, file: string): string {
  return file.startsWith(root) ? file.slice(root.length + 1) : file;
}

function safeLanguageName(locale: string): string {
  try {
    return languageName(locale);
  } catch {
    return locale;
  }
}
