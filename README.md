# paraedit

A local web GUI for editing [Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs) translations, so you don't have to edit `messages/*.json` by hand.

Run it in your project, and it opens a fast, searchable table with one row per key and one column per language. Edits are written straight back to your message files.

- **Find things fast.** A namespace tree and breadcrumbs follow the nesting in your JSON, and search understands key paths: `exempel.admin` shows everything under `exempel.admin`, at any depth.
- **See what's missing.** Filter on missing or empty translations, or on *warnings* (a translation whose `{variables}` differ from the base language).
- **Sort and page.** Click a column header to sort by key or by a language's text. Show all rows (the default) or 1000, 500, 100, 50 or 20 per page.
- **Link files anywhere.** The *Files* dialog shows which JSON files are linked, suggests message files it finds in the project, creates missing ones, and adds or removes languages.
- **Edit like a spreadsheet.** Click a cell and type. <kbd>Enter</kbd> saves and moves down, <kbd>Tab</kbd> moves to the next language, <kbd>Esc</kbd> cancels.
- **Stays in sync.** When the files change on disk (git pull, your editor, Paraglide tooling), the table reloads by itself.
- **Leaves your files alone.** Only the messages you changed are rewritten. Order, nesting and everything else are kept, and if your project uses Prettier, the changed files are formatted with your Prettier config.

It is a dev tool: no accounts, no review workflow, no server to deploy.

## Requirements

- Node.js 22 or later (or Bun)
- A Paraglide / inlang project: a `project.inlang/settings.json` using `@inlang/plugin-message-format`
- Network access the first time a project loads: inlang loads the plugins listed in `settings.json` from jsDelivr

## Install

Run it without installing:

```sh
npx paraedit
# or
bunx paraedit
```

Or add it to your project as a dev dependency:

```sh
npm i -D paraedit        # or: bun add -d paraedit
```

For the latest build from GitHub, use the prebuilt `dist` branch. It needs no build step at install:

```sh
npm i -D github:mrmaglet/paraedit#dist
# or
bun add -d github:mrmaglet/paraedit#dist
```

Then add a script such as `"translations": "paraedit"` to your `package.json`.

## Usage

Run `paraedit` from your project root (or any folder above `project.inlang`).

paraedit looks for a `*.inlang` folder in the current directory and up to four levels below it (skipping `node_modules`, `.git`, `dist` and similar). Then it starts a server on `http://localhost:4747` and opens your browser.

```
paraedit [--project <path>] [--port <number>] [--no-open]

  -p, --project <path>  The project.inlang folder (or a folder containing it)
      --port <number>   Port to listen on (default 4747; the next free one if taken)
      --no-open         Don't open the browser
  -h, --help            Show help
  -v, --version         Show version
```

The server listens on `127.0.0.1` only, and refuses requests whose `Host` or `Origin` isn't localhost.

### Searching

Terms are separated by spaces, and all of them must match. Matching ignores case.

| Query | Matches |
| --- | --- |
| `checkout` | keys or texts (in the visible languages) containing "checkout" |
| `exempel.admin` | keys with the segments `exempel.admin`, e.g. `exempel.admin.users.title` (also `exempel.administration.*`) |
| `exempel.admin.` | only keys below `exempel.admin` |
| `admin.users invite` | keys under `…admin.users…` that also contain "invite" in the key or text |

When the query is exactly a namespace, press <kbd>Enter</kbd> to open it as a folder. Press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to jump to the search field. Scope, search, filter and hidden languages are kept in the URL, so reloading or sharing the link shows the same view.

### Message files

Each language has its own JSON file. Where the files are is set by a *path pattern* in `project.inlang/settings.json` (`plugin.inlang.messageFormat.pathPattern`), in which `{locale}` stands for the language code:

| Pattern | Files |
| --- | --- |
| `./messages/{locale}.json` | `messages/sv.json`, `messages/en.json`, … |
| `./src/lib/i18n/{locale}.json` | `src/lib/i18n/sv.json`, … |
| `./locales/{locale}/common.json` | `locales/sv/common.json`, … |

The file name (or a folder in the path) must be the language code exactly as it is in `locales`, e.g. `sv`, `en`, `en-US` or `pt-BR`. A pattern contains `{locale}` once and ends in `.json`, and it is relative to the folder that holds `project.inlang`.

Open **Files** in the header (or click the file count in the footer) to:

- see every linked file per language, with its number of keys, and create the ones that are missing;
- link more files by typing a pattern (you see which files it will read) or by picking one of the suggestions paraedit finds in your project (files named after a language, or files in folders named after one);
- add a language, which creates an empty file for it in every linked location, or remove one (its files stay on disk).

The changes are written to `settings.json`, so Paraglide uses the same files.

You can link several patterns. inlang itself merges them and, when it saves, writes every key of a language to each of that language's files, so paraedit reads and saves each pattern on its own instead: a key is saved back to the file it came from, and new translations go to the file that has the key in another language. Paraglide still merges all of them when it compiles, so keep each key in one place; paraedit warns when a key is in more than one.

### Message syntax

Cells show and take Paraglide's message syntax, just as it appears in the JSON files:

- `Hello {name}` – `{name}` is a variable; Paraglide fills it in at runtime.
- `\{` and `\}` are literal braces, `\\` is a literal backslash.

Variables are highlighted. A variable that the base language doesn't have is flagged, and so is one that the base language has but the translation is missing.

### Interface language

paraedit's own interface is in English and Swedish. By default it follows your browser's language. The globe menu in the bottom-right corner switches language, and the browser remembers the choice.

The interface is itself translated with Paraglide JS (`project.inlang/` and `messages/*.json` in this repo). So if you run paraedit in a clone of this repo, it opens its own translations. To add a language, add it to `locales` in `project.inlang/settings.json`, fill in the new column, and open a pull request.

## Limitations (v0.1)

- **Variants are read-only.** Messages with plural/select variants (`"match": { … }`) are shown but can't be edited yet. Edit those in the JSON file.
- Functions and markup inside expressions (e.g. `{count: number}`) are read-only, for the same reason.
- You can't add, rename or delete keys. paraedit edits translations of keys that exist in at least one language.
- Only the message-format plugin's `pathPattern` files are watched for changes. Other plugins can be read and written, but changes made to their files outside paraedit aren't picked up automatically.
- Loading and saving go through `@inlang/sdk`, which writes its own helper files inside `project.inlang/` (`cache/`, `.lix/`, a `.gitignore` that ignores them, …), just like Paraglide's own tooling.

## Development

```sh
bun install
bun run dev        # API on :4748 against a copy of ./example in .dev/, Vite UI on http://localhost:5747
bun run dev:reset  # throw away your dev edits and copy ./example again
bun test           # unit tests + integration tests that edit a copy of ./example and check the JSON on disk
bun run typecheck
bun run build      # dist/cli.js (Node) + dist/web (static UI)
node dist/cli.js --project example
```

`bun run dev` edits a gitignored copy of `example/` in `.dev/example/`, so the committed example (used by the tests and CI) stays untouched. The copy survives restarts; `bun run dev:reset` starts over from `example/`. Running `bun src/cli.ts` in the repo root opens paraedit's own UI translations instead.

CI (`.github/workflows/ci.yml`) type-checks and tests the code, builds it with Node, and smoke-tests `dist/cli.js` under Node. On every push to `main`, `.github/workflows/dist-branch.yml` commits the build to the `dist` branch, which is what installs from GitHub use.

The runtime is plain Node (`node:http`, `node:fs`) with `@inlang/sdk` as its only dependency. The UI (React, Vite, Tailwind CSS v4, HeroUI v3) is built ahead of time into `dist/web`.

## License

MIT
