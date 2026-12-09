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
};

export type Catalog = {
  /** Absolute path to the project.inlang directory. */
  projectPath: string;
  baseLocale: string;
  locales: string[];
  /** Message files, relative to the project's parent directory. */
  files: string[];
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
  | "internal";

export type ErrorResponse = { error: string; code: ErrorCode; params?: Record<string, string> };

export type SaveResponse = { entry: Entry; revision: number } | ErrorResponse;
