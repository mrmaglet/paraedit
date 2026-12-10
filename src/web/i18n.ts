/**
 * paraglide-editor's own UI translations, compiled by Paraglide from ../../messages/*.json.
 * Edit those files (or run paraglide-editor in this repo) to change or add translations.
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
    case "invalid_key":
      return m["errors.invalid_key"]({ key: p["key"] ?? "" });
    case "duplicate_key":
      return m["errors.duplicate_key"]({ key: p["key"] ?? "" });
    case "create_failed":
      return m["errors.create_failed"]();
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
    case "invalid_expression":
      return m["syntax.invalid_expression"]({ text: p["text"] ?? "", example: "{price: number style=currency currency=SEK}" });
    case "invalid_markup":
      return m["syntax.invalid_markup"]({ text: p["text"] ?? "", example: "{#b}…{/b}" });
    case "invalid_message":
      return m["errors.invalid_message"]({ detail: p["detail"] ?? "" });
    case "invalid_pattern":
      return m["errors.invalid_pattern"]({ placeholder: "{locale}" });
    case "duplicate_pattern":
      return m["errors.duplicate_pattern"]();
    case "last_pattern":
      return m["errors.last_pattern"]();
    case "unknown_pattern":
      return m["errors.unknown_pattern"]({ pattern: p["pattern"] ?? "" });
    case "invalid_locale":
      return m["errors.invalid_locale"]({ locale: p["locale"] ?? "" });
    case "duplicate_locale":
      return m["errors.duplicate_locale"]({ locale: p["locale"] ?? "" });
    case "base_locale":
      return m["errors.base_locale"]();
    case "file_exists":
      return m["errors.file_exists"]();
    case "setup":
      return m["errors.setup"]({ status: p["status"] ?? "" });
    default:
      return problem.message;
  }
}

/** A language's name in that language, e.g. "Svenska" for "sv". */
export function languageName(locale: string): string {
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}
