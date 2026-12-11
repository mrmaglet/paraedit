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

Run it, and your browser opens:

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
| `--port <number>` | Port to use (a free one by default) |
| `--no-open` | Don't open the browser |

## Features

### Edit without friction
- **Spreadsheet feel.** Click a cell and type. <kbd>Enter</kbd> saves and moves down, <kbd>Tab</kbd> goes to the next language.
- **Full-page editing.** <kbd>Alt</kbd>+<kbd>Enter</kbd> opens a key with all its languages, variables and previews on one page.
- **Table or key panel.** Browse in a table, or in a list with the open key beside it. Panels are resizable.
- **New, renamed and deleted keys.** Write `admin.newarea.buttons` and the levels are created for you, or paste a whole list from a spreadsheet. Renaming or deleting a folder takes every key below it along, in every language, or does nothing at all.

### Find your way
- **Search** keys and texts together, or precisely: `shop.cart`, `sv:konto`, `de:!` (missing in German).
- **Filter and sort** per column or folder, or show only keys with missing translations or warnings. Drag columns to reorder.
- **Folder tree** that follows the nesting in your JSON and counts gaps and warnings per folder.
- **Shareable views.** Search, sort and filters live in the URL.

### Get it right
- **Warnings** for variables that differ from the base language, missing plural forms and unknown formatters.
- **Syntax check.** **Check** in the header lists broken JSON and placeholder errors with line and column, on a page you can keep in a tab of its own.
- **JSON preview** shows each message exactly as written in its file, ready to copy.
- **Live preview.** Change a test value and see the resulting text in every language.

### Plurals, variants and formatting
- **Plurals and variants.** Vary a text by count, rank, value or exact number. Each language gets the plural forms it needs.
- **Formatting.** Show a variable as a price, measure, percentage, date or relative time without learning the syntax.

### Fits your workflow
- **Small diffs.** Your files keep their order and nesting, and your Prettier config is used if you have one.
- **Live reload.** Picks up changes from git or your editor.
- **Light and dark.** Follows your system. The interface is in English and Swedish.

The [guide](docs/guide.md) covers search, adding keys, message syntax and variants in detail.

## Screenshots

### Browse keys in a panel

![The key panel: a list of keys on the left and the open key with all its languages beside it](docs/screenshots/panel.png)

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

- The first start needs an internet connection, because the plugins listed in `settings.json` are downloaded.
- The editor runs only on your machine and can't be reached from others.

## Development

```sh
bun install
bun run dev        # editor with hot reload, working on a copy of ./example
bun run dev:reset  # start over from ./example
bun test
bun run typecheck
bun run build
```

`bun run dev` edits a gitignored copy of `example/`, so the committed example stays untouched.

## License

[MIT](LICENSE)
