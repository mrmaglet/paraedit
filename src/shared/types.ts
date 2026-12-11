/** Shapes shared by the server API and the web UI. */

import type { Expression } from "./text.ts";

/**
 * A variable of a key, shared by all its languages (inlang keeps them on the bundle).
 * - input: passed in by the app, `m.key({ count })`.
 * - local: derived from another, e.g. `countPlural = count: plural`, used to pick variants.
 */
export type Declaration = { type: "input-variable"; name: string } | { type: "local-variable"; name: string; value: Expression };

/**
 * One variant of a message. `match` has a value per selector: a literal
 * ("one", "0", "kg") or "*" for anything. A plain message is one variant with no selectors.
 */
export type Variant = { match: Record<string, string>; text: string };

/** A language's message, as the UI edits it. */
export type MessageDraft = { selectors: string[]; variants: Variant[] };

export type Cell = {
  /** Message text in Paraglide's message syntax, e.g. "Hej {name}". With variants: the fallback variant's text. */
  text: string;
  /** False for messages paraglide-editor can't write back (literal arguments from other plugins). */
  editable: boolean;
  /** Input variables the message reads, through its selectors and derived variables too, e.g. ["count"]. */
  variables: string[];
  /** Set for messages with variants (plural, select, …): the variables that pick one. */
  selectors?: string[];
  /** Set for messages with variants, in display order: exact values, then plural categories, then the fallback. */
  variants?: Variant[];
};

export type Entry = {
  /** Bundle id, i.e. the dotted key path, e.g. "exempel.admin.users.title". */
  key: string;
  /** One cell per locale; a missing locale has no cell. */
  cells: Record<string, Cell>;
  /** The key's variables, shared by all languages. */
  declarations: Declaration[];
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

/** A language's message as it is written in its file. Without `line` and `text` the file doesn't have the key. */
export type Snippet = {
  /** Relative to the project's parent directory, with forward slashes. */
  file: string;
  line?: number;
  text?: string;
};

/** Saves one language's plain text (a message without variants). */
export type SaveTextRequest = { key: string; locale: string; text: string };

/**
 * Saves whole messages of one key, in one or more languages at once, and
 * optionally the key's variables. Languages not listed are left as they are.
 */
export type SaveMessagesRequest = { key: string; declarations?: Declaration[]; messages: Record<string, MessageDraft> };

export type SaveRequest = SaveTextRequest | SaveMessagesRequest;

/** A key to create, with its message in at least one language. */
export type CreateKey = { key: string; declarations?: Declaration[]; messages: Record<string, MessageDraft> };

/** Creates keys, all or none of them. `source` is the pathPattern to write to, for projects with several. */
export type CreateRequest = { keys: CreateKey[]; source?: string };

/** Declarations to take away from keys, if no language of the key uses them. */
export type RemoveUnusedRequest = { variables: { key: string; name: string }[] };

export type RemoveUnusedResponse = { removed: number; revision: number } | ErrorResponse;

/** Renames keys, all or none. A folder is renamed by listing every key below it. */
export type RenameRequest = { renames: { from: string; to: string }[] };

/** Takes keys away from every language, all or none. */
export type RemoveKeysRequest = { keys: string[] };

export type RenameResponse = { renamed: number; revision: number } | ErrorResponse;

export type RemoveKeysResponse = { removed: number; revision: number } | ErrorResponse;

export type CreateResponse = { entries: Entry[]; revision: number } | ErrorResponse;

/** Error codes the UI translates; `error` is an English fallback message. */
export type ErrorCode =
  | "unknown_locale"
  | "unknown_key"
  | "invalid_key"
  | "duplicate_key"
  | "create_failed"
  | "not_editable"
  | "bad_request"
  | "forbidden"
  | "unclosed"
  | "unopened"
  | "invalid_variable"
  | "invalid_expression"
  | "invalid_markup"
  | "invalid_message"
  | "invalid_pattern"
  | "duplicate_pattern"
  | "last_pattern"
  | "unknown_pattern"
  | "invalid_locale"
  | "duplicate_locale"
  | "base_locale"
  | "file_exists"
  | "reload_failed"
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

/** Message files paraglide-editor can link: the files of one pathPattern. */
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
