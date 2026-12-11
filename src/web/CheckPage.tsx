import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, SearchField, Spinner, ToggleButton } from "@heroui/react";
import type { CheckIssue, CheckReport, CheckSeverity } from "../shared/check.ts";
import type { ErrorResponse, RemoveUnusedRequest } from "../shared/types.ts";
import { ApiError, describe, getLocale, languageName, m, type Problem } from "./i18n.ts";
import { Flag } from "./components/Flag.tsx";
import { ThemeToggle } from "./components/ThemeToggle.tsx";
import { LanguageMenu } from "./components/LanguageMenu.tsx";
import { ArrowLeft, Check, CircleX, Info, ListChecks, Refresh, Warning } from "./components/icons.tsx";

/** The path the check is served at; any other path is the editor. */
export const CHECK_PATH = "/check";

/**
 * The name of the editor's browser tab. Links from the check open keys in it:
 * in the editor's own tab when the check is beside it in another, or in this
 * tab when the check was opened in place of the editor.
 */
export const EDITOR_WINDOW = "paraglide-editor";

export function editorHref(key?: string): string {
  return key ? `/#${new URLSearchParams({ key })}` : "/";
}

const SEVERITIES: CheckSeverity[] = ["error", "warning", "info"];

async function fetchReport(): Promise<CheckReport> {
  const res = await fetch("/api/check");
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const error = body as ErrorResponse | undefined;
    if (error?.code) throw new ApiError(error.code, error.error, error.params);
    throw new ApiError("check", `Could not run the check (${res.status})`, { status: String(res.status) });
  }
  return body as CheckReport;
}

/** Declarations the check found unused, as the fix takes them. */
const isUnused = (issue: CheckIssue) => (issue.code === "unused_input" || issue.code === "unused_local") && issue.key !== undefined && issue.params?.["name"] !== undefined;

async function removeUnused(issues: CheckIssue[]): Promise<{ removed: number }> {
  const request: RemoveUnusedRequest = { variables: issues.filter(isUnused).map((i) => ({ key: i.key!, name: i.params!["name"]! })) };
  const res = await fetch("/api/check/unused", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
  const body: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const error = body as ErrorResponse | undefined;
    if (error?.code) throw new ApiError(error.code, error.error, error.params);
    throw new ApiError("check", `Could not fix (${res.status})`, { status: String(res.status) });
  }
  return body as { removed: number };
}

/**
 * The syntax check as a page of its own, so it can be kept in a tab beside the
 * editor. It runs again by itself whenever the files change.
 */
export function CheckPage() {
  const [report, setReport] = useState<CheckReport>();
  const [error, setError] = useState<Problem>();
  const [running, setRunning] = useState(false);
  const [shown, setShown] = useState<Set<CheckSeverity>>(() => new Set(SEVERITIES));
  const [hiddenLocales, setHiddenLocales] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  /** A fix is being saved; the buttons wait for it. */
  const [fixing, setFixing] = useState(false);
  const [notice, setNotice] = useState<string>();

  const run = useCallback(async () => {
    setRunning(true);
    try {
      setReport(await fetchReport());
      setError(undefined);
    } catch (e) {
      setError(e instanceof ApiError ? e : { code: "internal", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setRunning(false);
    }
  }, []);

  // Again when the files change: saved here or in another tab, or edited elsewhere (even into broken JSON).
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    void run();
    const later = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void run(), 250);
    };
    const events = new EventSource("/api/events");
    for (const event of ["reload", "saved", "problem"]) events.addEventListener(event, later);
    return () => {
      clearTimeout(timer.current);
      events.close();
    };
  }, [run]);

  useEffect(() => {
    document.title = `${m["check.title"]()} · paraglide-editor`;
  }, []);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = useMemo(() => {
    if (!report) return [];
    return report.issues.filter((issue) => {
      if (issue.locale && hiddenLocales.has(issue.locale)) return false;
      if (words.length === 0) return true;
      const haystack = [issue.file, issue.key, issue.variant, issue.excerpt, issue.source, issueText(issue)].join("\n").toLowerCase();
      return words.every((w) => haystack.includes(w));
    });
  }, [report, hiddenLocales, query]);
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, visible.filter((i) => i.severity === s).length])) as Record<CheckSeverity, number>;
  const listed = visible.filter((i) => shown.has(i.severity));
  const unused = listed.filter(isUnused);

  /** Takes the declarations away, then checks again (the files changed). */
  const fix = async (issues: CheckIssue[]) => {
    setFixing(true);
    setNotice(undefined);
    try {
      const { removed } = await removeUnused(issues);
      if (removed < issues.length) setNotice(m["check.fix_skipped"]({ count: issues.length - removed }));
      await run();
    } catch (e) {
      setError(e instanceof ApiError ? e : { code: "internal", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setFixing(false);
    }
  };

  const toggle = <T,>(set: Set<T>, value: T, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };

  const projectName = report?.projectPath.split(/[\\/]/).slice(-2).join("/");

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-separator px-4 py-2.5">
        <div className="mr-2 flex items-baseline gap-2">
          <span className="font-semibold tracking-tight">paraglide-editor</span>
          <span className="flex items-center gap-1.5 self-center font-medium">
            <ListChecks className="size-4 text-muted" />
            {m["check.title"]()}
          </span>
          {projectName && (
            <span className="font-mono text-xs text-muted" title={report?.projectPath}>
              {projectName}
            </span>
          )}
        </div>
        <a href={editorHref()} target={EDITOR_WINDOW} className="button button--ghost button--sm">
          <ArrowLeft className="size-3.5" />
          <span className="btn-label">{m["check.back"]()}</span>
        </a>
        <div className="ml-auto flex items-center gap-3 text-xs text-muted">
          {report && (
            <span title={m["check.live_hint"]()}>
              {m["check.checked_at"]({ time: new Date(report.checkedAt).toLocaleTimeString(getLocale()) })}
            </span>
          )}
          <Button size="sm" variant="secondary" onPress={() => void run()} isDisabled={running}>
            <Refresh className={`size-3.5 ${running ? "animate-spin motion-reduce:animate-none" : ""}`} />
            <span className="btn-label">{m["check.rerun"]()}</span>
          </Button>
        </div>
      </header>

      {report && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-separator px-4 py-2">
          <div className="flex items-center gap-1.5" role="group" aria-label={m["check.severity_label"]()}>
            {SEVERITIES.map((severity) => (
              <ToggleButton
                key={severity}
                size="sm"
                className="h-7 gap-1.5 text-xs"
                isSelected={shown.has(severity)}
                onChange={(on) => setShown(toggle(shown, severity, on))}
              >
                <SeverityIcon severity={severity} />
                <span className="btn-label tabular-nums">{severityCount(severity, counts[severity])}</span>
              </ToggleButton>
            ))}
          </div>
          {report.locales.length > 1 && (
            <div className="flex items-center gap-1.5" role="group" aria-label={m["check.locale_filter"]()}>
              {report.locales.map((locale) => (
                <ToggleButton
                  key={locale}
                  size="sm"
                  className="h-7 gap-1.5 font-mono text-xs"
                  isSelected={!hiddenLocales.has(locale)}
                  onChange={(on) => setHiddenLocales(toggle(hiddenLocales, locale, !on))}
                >
                  <Flag locale={locale} className={hiddenLocales.has(locale) ? "opacity-50" : undefined} />
                  <span className="btn-label">{locale}</span>
                </ToggleButton>
              ))}
            </div>
          )}
          <SearchField aria-label={m["check.search_label"]()} value={query} onChange={setQuery} className="w-full max-w-sm min-w-52 flex-1">
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder={m["check.search_placeholder"]()} />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-auto">
        {!report ? (
          <div className="grid h-full place-items-center text-muted">{error ? <p className="text-danger">{describeProblem(error)}</p> : <Spinner />}</div>
        ) : (
          <div className="mx-auto max-w-6xl space-y-6 px-4 py-5">
            {error && (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground">
                {describeProblem(error)}
              </p>
            )}
            {notice && (
              <p role="status" className="rounded-md bg-surface-secondary px-3 py-2 text-sm">
                {notice}
              </p>
            )}
            {unused.length > 1 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-separator px-3 py-2 text-sm">
                <Warning className="size-3.5 shrink-0 text-warning" aria-hidden />
                <span className="flex-1">{m["check.unused_summary"]({ count: unused.length })}</span>
                <Button size="sm" variant="secondary" onPress={() => void fix(unused)} isDisabled={fixing}>
                  {m["check.remove_all_unused"]({ count: unused.length })}
                </Button>
              </div>
            )}
            {report.issues.length === 0 ? (
              <p className="flex items-center gap-2 rounded-lg bg-success-soft px-4 py-3 text-success-soft-foreground">
                <Check className="size-4" />
                {m["check.all_clear"]({ count: report.files.length })}
              </p>
            ) : (
              listed.length === 0 && <p className="text-muted">{m["check.none_shown"]()}</p>
            )}
            <FileTable report={report} issues={visible} />
            {groupByFile(listed).map(([file, issues]) => (
              <FileIssues key={file} file={file} issues={issues} onFix={fixing ? undefined : (issue) => void fix([issue])} />
            ))}
            <p className="text-xs text-muted">{m["check.tab_tip"]()}</p>
          </div>
        )}
      </main>

      <footer className="flex items-center gap-4 border-t border-separator px-4 py-1.5 text-xs text-muted">
        <span>{m["check.live_hint"]()}</span>
        <span className="ml-auto" />
        <ThemeToggle />
        <LanguageMenu />
      </footer>
    </div>
  );
}

function describeProblem(problem: Problem): string {
  return problem.code === "check" ? m["check.load_failed"]({ status: problem.params?.["status"] ?? "" }) : describe(problem);
}

function severityCount(severity: CheckSeverity, count: number): string {
  if (severity === "error") return m["check.count_error"]({ count });
  if (severity === "warning") return m["check.count_warning"]({ count });
  return m["check.count_info"]({ count });
}

function severityLabel(severity: CheckSeverity): string {
  if (severity === "error") return m["check.severity_error"]();
  if (severity === "warning") return m["check.severity_warning"]();
  return m["check.severity_info"]();
}

function SeverityIcon({ severity }: { severity: CheckSeverity }) {
  const label = severityLabel(severity);
  if (severity === "error") return <CircleX className="size-3.5 shrink-0 text-danger" aria-label={label} />;
  if (severity === "warning") return <Warning className="size-3.5 shrink-0 text-warning" aria-label={label} />;
  return <Info className="size-3.5 shrink-0 text-accent" aria-label={label} />;
}

/** Issues by file, in the report's order; the project's own ("") first. */
function groupByFile(issues: CheckIssue[]): [string, CheckIssue[]][] {
  const groups = Map.groupBy(issues, (i) => i.file);
  return [...groups].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : 0));
}

function FileTable({ report, issues }: { report: CheckReport; issues: CheckIssue[] }) {
  const several = new Set(report.files.map((f) => f.pattern)).size > 1;
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">{m["check.files_heading"]()}</h2>
      <div className="overflow-hidden rounded-lg border border-separator">
        <table className="w-full text-sm">
          <tbody>
            {report.files.map((file) => {
              const own = issues.filter((i) => i.file === file.file);
              return (
                <tr key={file.file} className="border-b border-separator last:border-0">
                  <td className="w-9 py-1.5 pr-2 pl-3">
                    <Flag locale={file.locale} className="shrink-0" />
                  </td>
                  <td className="py-1.5 pr-3">
                    <a href={`#${encodeURIComponent(file.file)}`} className="font-mono text-xs hover:underline">
                      {file.file}
                    </a>
                    {several && <span className="ml-2 font-mono text-xs text-muted">{file.pattern}</span>}
                  </td>
                  <td className="py-1.5 pr-3 text-xs whitespace-nowrap">
                    {!file.exists ? (
                      <span className="text-warning">{m["check.file_missing"]()}</span>
                    ) : !file.valid ? (
                      <span className="font-medium text-danger">{m["check.file_invalid"]()}</span>
                    ) : (
                      <span className="text-success">{m["check.file_ok"]()}</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-right text-xs whitespace-nowrap text-muted tabular-nums">
                    {file.exists && file.valid ? m["check.file_keys"]({ count: file.keys }) : ""}
                  </td>
                  <td className="py-1.5 pr-3">
                    <span className="flex justify-end gap-3 text-xs tabular-nums">
                      {SEVERITIES.map((severity) => {
                        const count = own.filter((i) => i.severity === severity).length;
                        return (
                          <span key={severity} className={`flex items-center gap-1 ${count ? "" : "opacity-30"}`} title={severityLabel(severity)}>
                            <SeverityIcon severity={severity} />
                            {count}
                          </span>
                        );
                      })}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FileIssues({ file, issues, onFix }: { file: string; issues: CheckIssue[]; onFix: ((issue: CheckIssue) => void) | undefined }) {
  const locale = issues.find((i) => i.locale)?.locale;
  return (
    <section id={file ? encodeURIComponent(file) : undefined} className="scroll-mt-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        {file ? (
          <>
            {locale && <Flag locale={locale} />}
            <span className="font-mono">{file}</span>
          </>
        ) : (
          m["check.project_heading"]()
        )}
      </h2>
      <ul className="divide-y divide-separator overflow-hidden rounded-lg border border-separator">
        {issues.map((issue, i) => (
          <IssueRow key={i} issue={issue} onFix={onFix} />
        ))}
      </ul>
    </section>
  );
}

function KeyLink({ issueKey }: { issueKey: string }) {
  return (
    <a
      href={editorHref(issueKey)}
      target={EDITOR_WINDOW}
      className="font-mono text-xs text-accent hover:underline"
      title={m["check.open_key"]({ key: issueKey })}
    >
      {issueKey}
    </a>
  );
}

function IssueRow({ issue, onFix }: { issue: CheckIssue; onFix: ((issue: CheckIssue) => void) | undefined }) {
  const fixable = isUnused(issue);
  return (
    <li className="grid grid-cols-[auto_6.5rem_1fr_auto] gap-x-3 gap-y-1 px-3 py-2 text-sm">
      <span className="pt-0.5">
        <SeverityIcon severity={issue.severity} />
      </span>
      <span
        className="pt-0.5 font-mono text-xs whitespace-nowrap text-muted tabular-nums"
        title={issue.line ? (issue.column ? m["check.position"]({ line: issue.line, column: issue.column }) : m["check.line_only"]({ line: issue.line })) : undefined}
      >
        {issue.line ? `${issue.line}:${issue.column ?? 1}` : ""}
      </span>
      <div className="min-w-0">
        <p>
          {issue.key && (
            <>
              <KeyLink issueKey={issue.key} />
              {issue.variant && <span className="ml-1.5 font-mono text-xs text-muted">[{issue.variant}]</span>}
              <span className="mx-1.5 text-muted">·</span>
            </>
          )}
          {issueText(issue)}
        </p>
        {issue.source !== undefined && <SourceLine source={issue.source} column={issue.column} />}
      </div>
      <span>
        {fixable && (
          <Button size="sm" variant="secondary" className="h-7 text-xs" onPress={() => onFix?.(issue)} isDisabled={!onFix}>
            {m["check.remove_unused"]({ declaration: `${issue.code === "unused_input" ? "input" : "local"} ${issue.params!["name"]}` })}
          </Button>
        )}
      </span>
    </li>
  );
}

/** The file's line, with the character the issue points at marked. */
function SourceLine({ source, column: original }: { source: string; column: number | undefined }) {
  // Without the line's indent, which only pushes it to the right.
  const indent = /^\s*/.exec(source)![0].length;
  const chars = [...source.slice(indent)];
  const column = original === undefined ? undefined : Math.max(1, original - indent);
  // Long lines are cut down to the part around the column.
  const at = column ? column - 1 : 0;
  const from = Math.max(0, Math.min(at - 60, chars.length - 120));
  const to = Math.min(chars.length, from + 120);
  const part = (a: number, b: number) => chars.slice(a, b).join("");
  let content: ReactNode = part(from, to);
  if (column && at < chars.length) {
    content = (
      <>
        {part(from, at)}
        <mark className="rounded-sm bg-danger-soft text-danger-soft-foreground">{chars[at]}</mark>
        {part(at + 1, to)}
      </>
    );
  } else if (column) {
    content = (
      <>
        {part(from, to)}
        <mark className="rounded-sm bg-danger-soft px-0.5 text-danger-soft-foreground"> </mark>
      </>
    );
  }
  return (
    <pre className="mt-1 overflow-x-auto rounded bg-surface-secondary px-2 py-1 font-mono text-xs whitespace-pre text-muted">
      {from > 0 && "…"}
      {content}
      {to < chars.length && "…"}
    </pre>
  );
}

/** What an issue means, in the UI's language. */
function issueText(issue: CheckIssue): string {
  const p = issue.params ?? {};
  const text = issue.excerpt ?? "";
  const language = (locale: string | undefined) => (locale ? languageName(locale) : "");
  const json = () => jsonReason(p["reason"] ?? "", text);
  switch (issue.code) {
    case "unclosed":
    case "unopened":
    case "invalid_variable":
    case "invalid_expression":
    case "invalid_markup":
      return describe({ code: issue.code, params: { text }, message: issue.code });
    case "json_syntax":
      return m["check_issue.json_syntax"]({ reason: json() });
    case "settings_syntax":
      return m["check_issue.settings_syntax"]({ reason: json() });
    case "not_object":
      return m["check_issue.not_object"]();
    case "settings_base_locale":
      return m["check_issue.settings_base_locale"]({ locale: p["locale"] ?? "" });
    case "load_error":
      return m["check_issue.load_error"]({ detail: p["detail"] ?? "" });
    case "duplicate_key":
      return m["check_issue.duplicate_key"]({ name: p["name"] ?? "" });
    case "invalid_value":
      return m["check_issue.invalid_value"]({ type: p["type"] ?? "" });
    case "array_value":
      return m["check_issue.array_value"]({ key: issue.key ?? "" });
    case "extra_items":
      return m["check_issue.extra_items"]({ count: Number(p["count"] ?? 0) });
    case "no_variants":
      return m["check_issue.no_variants"]();
    case "invalid_declaration":
      return m["check_issue.invalid_declaration"]({ text, example: "input count · local countPlural = count: plural" });
    case "invalid_match":
      return m["check_issue.invalid_match"]({ text });
    case "match_not_selector":
      return m["check_issue.match_not_selector"]({ name: p["name"] ?? "" });
    case "empty_placeholder":
      return m["check_issue.empty_placeholder"]({ text, example: "{name}" });
    case "double_braces":
      return m["check_issue.double_braces"]({ text, example: `{${p["name"] || "name"}}` });
    case "icu_syntax":
      return m["check_issue.icu_syntax"]({ text });
    case "unbalanced_markup":
      return m["check_issue.unbalanced_markup"]({ name: p["name"] ?? "", example: `{#${p["name"] ?? "b"}}…{/${p["name"] ?? "b"}}` });
    case "encoding":
      return m["check_issue.encoding"]({ text });
    case "unused_input":
      return m["check_issue.unused_input"]({ name: p["name"] ?? "" });
    case "unused_local":
      return m["check_issue.unused_local"]({ name: p["name"] ?? "" });
  }
}

function jsonReason(reason: string, found: string): string {
  switch (reason) {
    case "bom":
      return m["check_json.bom"]();
    case "empty":
      return m["check_json.empty"]();
    case "unexpected_end":
      return m["check_json.unexpected_end"]();
    case "trailing_comma":
      return m["check_json.trailing_comma"]();
    case "missing_comma":
      return m["check_json.missing_comma"]();
    case "missing_colon":
      return m["check_json.missing_colon"]();
    case "comment":
      return m["check_json.comment"]();
    case "single_quotes":
      return m["check_json.single_quotes"]();
    case "unquoted_key":
      return m["check_json.unquoted_key"]();
    case "unterminated_string":
      return m["check_json.unterminated_string"]();
    case "control_character":
      return m["check_json.control_character"]();
    case "invalid_escape":
      return m["check_json.invalid_escape"]({ example: "\\\\" });
    case "invalid_number":
      return m["check_json.invalid_number"]();
    case "extra_content":
      return m["check_json.extra_content"]();
    default:
      return m["check_json.unexpected_character"]({ found });
  }
}
