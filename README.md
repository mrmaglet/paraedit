# paraglide-editor

**Edit your [Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs) translations in a table instead of in JSON.**

paraglide-editor is a web GUI that runs locally in your project. Every key is a row, every language is a column, and edits are saved straight to your message files. No account, no cloud, nothing to deploy.

> Unofficial community tool. Not affiliated with or endorsed by Paraglide JS, inlang or General Translation.

![The paraglide-editor table: one row per key, one column per language, with a missing German text highlighted](docs/screenshots/table.png)

## Quick start

You need Node.js 22 or later and a project that already uses Paraglide. Install from GitHub (prebuilt, no build step):

```sh
npm i -D github:mrmaglet/paraglide-editor#dist
# or
bun add -d github:mrmaglet/paraglide-editor#dist
```

Add a script to your `package.json`:

```json
"scripts": {
  "translations": "paraglide-editor"
}
```

Run it, and your browser opens at `http://localhost:4747`:

```sh
npm run translations
```

> **Coming soon to npm:** `npm i -D paraglide-editor`, or `npx paraglide-editor` without installing.

## Configuration

paraglide-editor has no config file of its own. It reads the same `project.inlang/settings.json` as Paraglide, so a standard setup works as it is.

### Your files are somewhere else

paraglide-editor follows the `pathPattern` in your settings, whatever the files and folders are called:

```jsonc
// project.inlang/settings.json
{
  "baseLocale": "en",
  "locales": ["en", "sv", "de"],
  "modules": [
    "https://cdn.jsdelivr.net/npm/@inlang/plugin-message-format@4/dist/index.js"
  ],
  "plugin.inlang.messageFormat": {
    "pathPattern": "./src/i18n/{locale}.json"
  }
}
```

| Your files | `pathPattern` |
| --- | --- |
| `messages/en.json` (the usual place) | `"./messages/{locale}.json"` |
| `src/i18n/en.json` | `"./src/i18n/{locale}.json"` |
| `locales/en/common.json` | `"./locales/{locale}/common.json"` |
| Outside the project folder | `"../shared/messages/{locale}.json"` |
| In several places | `["./messages/{locale}.json", "./locales/{locale}/emails.json"]` |

Paths are relative to the folder that contains `project.inlang`. The files must be in the format of inlang's `plugin-message-format`.

You can also do this in the GUI. **Files** shows what is linked, suggests message files it finds in your project, and adds or removes languages:

![The Files dialog, with linked files per language and a suggested file to link](docs/screenshots/files.png)

### Your inlang project is somewhere else

paraglide-editor finds any `*.inlang` folder in the current folder or up to four levels below. If there are several, as in a monorepo, point to the one you want:

```sh
npm run translations -- --project apps/web/project.inlang
```

| Option | |
| --- | --- |
| `-p`, `--project <path>` | The inlang project folder to open |
| `--port <number>` | Port to use (default 4747, or the next free one) |
| `--no-open` | Don't open the browser |

## Features

| | |
| --- | --- |
| **Table editing** | Click a cell and type. <kbd>Enter</kbd> saves and moves down, <kbd>Tab</kbd> goes to the next language. |
| **Full-page editing** | Open a key with <kbd>Alt</kbd>+<kbd>Enter</kbd> to see all its languages, variables and previews on one page. |
| **Table or key panel** | Browse the keys in a table, or in a panel with the open key beside it. Both side panels can be resized by dragging, and the key list has its own filter. |
| **New keys** | Press <kbd>N</kbd>, or <kbd>+</kbd> on a folder or key. Write `admin.newarea.buttons` and the levels are created for you, or paste a whole list from a spreadsheet. |
| **Rename and delete** | The pencil and trash icons on a key (in its form) or on a folder header rename or delete it. A folder takes every key below it along, in every language. Nothing changes unless all of it can be done. |
| **Sort** | By key or by any language, within folders or as one flat list. Drag columns to reorder them. |
| **Filter** | Per column, per folder, or only keys with missing translations or warnings. |
| **Search** | Keys and texts together, or precisely: `shop.cart`, `sv:konto`, `de:!` (missing in German). |
| **Folder tree** | Follows the nesting in your JSON and counts the gaps and warnings in each folder. |
| **Warnings** | Catches variables that differ from the base language, missing plural forms and unknown formatters. |
| **Syntax check** | **Check** in the header reads the files on disk and lists broken JSON, parse errors in placeholders and declarations, and unused variables, with line and column. Missing texts and warnings stay in the editor. It is a page of its own (`/check`), so you can open it in a tab beside the editor. |
| **JSON preview** | See each language's message exactly as it is written in its file, with file name and line, and copy it. |
| **Plurals and variants** | Vary a text by count, rank, value or exact number. Each language gets the plural forms it needs. |
| **Formatting** | Show a variable as a price, measure, percentage, date or relative time without learning the syntax. |
| **Live preview** | Change a test value and see the resulting text in every language. |
| **Live reload** | Picks up changes from git or your editor. |
| **Small diffs** | Keeps the order and nesting of your files, and uses your Prettier config if you have one. |
| **Shareable views** | Search, sort and filters are kept in the URL. |
| **Light and dark** | Follows your system, or switch with the button in the footer. The interface is in English and Swedish. |

The [guide](docs/guide.md) covers search, adding keys, message syntax and variants in detail.

## Screenshots

### Full page: one key, every language

With `count` set to 3, English uses its general form and Polish its "few" form.

![A key opened as a full page, with English and Polish plural forms and a preview](docs/screenshots/form.png)

### Sort and filter

![Keys filtered on "account" and sorted by the English text](docs/screenshots/sort-filter.png)

### Find what's missing

![Only the keys that lack a translation, with the gaps highlighted](docs/screenshots/missing.png)

### Prices, dates and units

![Formatting a variable as a price, with the result in four languages](docs/screenshots/format.png)

### Plurals for every language

![The Vary dialog, showing which plural forms each language gets](docs/screenshots/vary.png)

### Dark mode

![The table in dark mode](docs/screenshots/table-dark.png)

## Good to know

- You can add keys, but not rename or delete them yet.
- The first start needs internet access, because inlang downloads the plugins listed in `settings.json`.
- The server only listens on `127.0.0.1`, so it can't be reached from other machines.
- inlang writes some helper files inside `project.inlang/`, just as it does when you use Paraglide.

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

`bun run dev` edits a gitignored copy of `example/` in `.dev/example/`, so the committed example (used by the tests and CI) stays untouched. The copy survives restarts; `bun run dev:reset` starts over from `example/`. Running `bun src/cli.ts` in the repo root opens paraglide-editor's own UI translations instead.

CI (`.github/workflows/ci.yml`) type-checks and tests the code, builds it with Node, and smoke-tests `dist/cli.js` under Node. On every push to `main`, `.github/workflows/dist-branch.yml` commits the build to the `dist` branch, which is what installs from GitHub use.

The runtime is plain Node (`node:http`, `node:fs`) with `@inlang/sdk` as its only dependency. The UI (React, Vite, Tailwind CSS v4, HeroUI v3) is built ahead of time into `dist/web`.

## License

[MIT](LICENSE)
