/**
 * paraedit's own UI translations, compiled by Paraglide from ../../messages/*.json.
 * Edit those files (or run paraedit in this repo) to change or add translations.
 */
import { m } from "./paraglide/messages.js";
import { getLocale, locales, setLocale, type Locale } from "./paraglide/runtime.js";

export { m, getLocale, locales, setLocale, type Locale };

/** A problem to show the user: a code to translate, with an English fallback. */
export type Problem = { code: string; params?: Record<string, string>; message: string };

export class ApiError extends Error implements Problem {
  constructor(
    readonly code: string,
    message: string,
    readonly params: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** Translates a problem from the server or the text parser; falls back to its English message. */
export function describe(problem: Problem): string {
  const p = problem.params ?? {};
  const braces = { open: "{", close: "}" };
  switch (problem.code) {
    case "unknown_locale":
      return m["errors.unknown_locale"]({ locale: p["locale"] ?? "" });
    case "unknown_key":
      return m["errors.unknown_key"]({ key: p["key"] ?? "" });
    case "not_editable":
      return m["errors.not_editable"]();
    case "bad_request":
      return m["errors.bad_request"]();
    case "forbidden":
      return m["errors.forbidden"]();
    case "reload_failed":
      return m["errors.reload_failed"]({ detail: p["detail"] ?? "" });
    case "load_catalog":
      return m["errors.load_catalog"]({ status: p["status"] ?? "" });
    case "unclosed":
      return m["syntax.unclosed"]({ ...braces, escaped: "\\{" });
    case "unopened":
      return m["syntax.unopened"]({ ...braces, escaped: "\\}" });
    case "invalid_variable":
      return m["syntax.invalid_variable"]({ text: p["text"] ?? "", escaped: "\\{" });
    default:
      return problem.message;
  }
}

/** A language's name in that language, e.g. "Svenska" for "sv". */
export function languageName(locale: string): string {
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}
