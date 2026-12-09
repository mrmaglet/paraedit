/** Shapes shared by the server API and the web UI. */

export type Cell = {
  /** Message text in Paraglide's message syntax, e.g. "Hej {name}". */
  text: string;
  /** False for messages paraedit cannot edit yet (variants, functions, markup). */
  editable: boolean;
  /** Variable names used in the text, e.g. ["name"]. */
  variables: string[];
  /** Set for messages with variants: one line per variant, for display only. */
  variants?: { match: string; text: string }[];
};

export type Entry = {
  /** Bundle id, i.e. the dotted key path, e.g. "exempel.admin.users.title". */
  key: string;
  /** One cell per locale; a missing locale has no cell. */
  cells: Record<string, Cell>;
  /** The pathPattern whose files hold this key; only set when the project has several. */
  source?: string;
};

export type Catalog = {
  /** Absolute path to the project.inlang directory. */
  projectPath: string;
  baseLocale: string;
  locales: string[];
  /** Message files, relative to the project's parent directory. */
  files: string[];
  /** The message-format plugin's pathPatterns, e.g. ["./messages/{locale}.json"]. */
  patterns: string[];
  entries: Entry[];
  /** Load errors reported by the SDK or its plugins. */
  errors: string[];
  /** Increases every time the project is (re)loaded or saved. */
  revision: number;
};

export type SaveRequest = { key: string; locale: string; text: string };

/** Error codes the UI translates; `error` is an English fallback message. */
export type ErrorCode =
  | "unknown_locale"
  | "unknown_key"
  | "not_editable"
  | "bad_request"
  | "forbidden"
  | "unclosed"
  | "unopened"
  | "invalid_variable"
  | "invalid_pattern"
  | "duplicate_pattern"
  | "last_pattern"
  | "unknown_pattern"
  | "invalid_locale"
  | "duplicate_locale"
  | "base_locale"
  | "file_exists"
  | "internal";

export type ErrorResponse = { error: string; code: ErrorCode; params?: Record<string, string> };

export type SaveResponse = { entry: Entry; revision: number } | ErrorResponse;

/** A message file a pathPattern resolves to for one locale. */
export type LinkedFile = {
  locale: string;
  /** Relative to the project's parent directory, with forward slashes. */
  path: string;
  exists: boolean;
  /** Messages in the file; undefined if it is missing or not valid JSON. */
  keys: number | undefined;
};

/** Message files paraedit can link: the files of one pathPattern. */
export type Suggestion = {
  pattern: string;
  /** Locale codes found on disk for this pattern, e.g. ["en", "sv"]. */
  found: string[];
};

export type Setup = {
  /** Absolute path of the folder that pathPatterns are relative to (project.inlang's parent). */
  root: string;
  settingsFile: string;
  baseLocale: string;
  locales: string[];
  patterns: { pattern: string; files: LinkedFile[] }[];
  suggestions: Suggestion[];
};

export type SetupAction =
  | { action: "add_pattern"; pattern: string }
  | { action: "remove_pattern"; pattern: string }
  | { action: "add_locale"; locale: string }
  | { action: "remove_locale"; locale: string; deleteFiles?: boolean }
  | { action: "create_file"; pattern: string; locale: string };
