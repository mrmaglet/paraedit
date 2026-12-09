# paraedit guide

The details behind the [README](../README.md): search syntax, message files, message syntax and variants.

## Searching

Terms are separated by spaces, and all of them must match. Matching ignores case.

| Query | Matches |
| --- | --- |
| `checkout` | keys or texts (in the visible languages) containing "checkout" |
| `exempel.admin` | keys with the segments `exempel.admin`, e.g. `exempel.admin.users.title` (also `exempel.administration.*`) |
| `exempel.admin.` | only keys below `exempel.admin` |
| `admin.users invite` | keys under `…admin.users…` that also contain "invite" in the key or text |
| `key:title` | "title" in the key only |
| `sv:konto` | "konto" in the Swedish text only (any language in the project, shown or hidden) |
| `sv:!` | keys where Swedish is missing or empty |
| `!` | keys where any visible language is missing or empty |
| `-draft` | excludes what matches "draft" |
| `"log in"` | several words as one term |

When the query is exactly a namespace, press <kbd>Enter</kbd> to open it as a folder. A folder shows the keys of its subfolders too; turn off *Show keys from subfolders* above the tree to see only the keys directly in it. Press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to jump to the search field. Scope, search, filter and hidden languages are kept in the URL, so reloading or sharing the link shows the same view.

## Message files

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
- add a language, which creates an empty file for it in every linked location, or remove one (you choose whether its files are deleted too).

The changes are written to `settings.json`, so Paraglide uses the same files.

You can link several patterns. inlang itself merges them and, when it saves, writes every key of a language to each of that language's files, so paraedit reads and saves each pattern on its own instead: a key is saved back to the file it came from, and new translations go to the file that has the key in another language. Paraglide still merges all of them when it compiles, so keep each key in one place; paraedit warns when a key is in more than one.

## Message syntax

Cells show and take Paraglide's message syntax, just as it appears in the JSON files, highlighted as you type:

- `Hello {name}` – `{name}` is a variable; Paraglide fills it in at runtime.
- `{price: number style=currency currency=SEK}` – a variable with a formatter and its options. Paraglide compiles `number` (also `style=percent`, `style=unit unit=kilogram`, decimals, notation…), `datetime` (`dateStyle`, `timeStyle`, …), `date`, `time`, `relativetime` (`unit=day`, `numeric=auto`) and `plural`. Write `|two words|` for a value with spaces and `$name` for another variable.
- `{#link}terms{/link}`, `{#br/}` – markup, for Paraglide's `parts()` API.
- `\{` and `\}` are literal braces, `\\` is a literal backslash.

A variable that the base language doesn't have is flagged, and so is one that the base language has but the translation is missing. You don't have to type formatters: click a placeholder under a field in the form and pick how it is shown.

## Variants

A message with variants has a text per *case*, as in the JSON files (`"declarations"`, `"selectors"`, `"match"`). paraedit shows the cases in words: `one · 1, 21, 31…` for a plural form with example numbers, `count = 0` for an exact number, `unit = kg` for a value, and *Otherwise* for the fallback (`*`).

- In the table, click a case to edit its text; <kbd>Enter</kbd> goes on to the next case.
- In the form, add the plural forms a language is missing, an exact number or a value with one click, remove a case, or stop varying on a variable. *Vary…* adds variation to every language at once; *Remove variation* keeps only the "otherwise" text.
- A missing translation starts from the base language's cases, adapted to the language's plural forms.
- Variables are shared by all languages of a key. paraedit declares the ones the texts use and the derived ones it needs (`local countPlural = count: plural`), and removes derived ones that nothing uses any more.
- Sorting a language column sorts messages with variants by their "otherwise" text: the message's normal sentence, which every message has.

## Interface language

paraedit's own interface is in English and Swedish. By default it follows your browser's language. The globe menu in the bottom-right corner switches language, and the browser remembers the choice.

The interface is itself translated with Paraglide JS (`project.inlang/` and `messages/*.json` in this repo). So if you run paraedit in a clone of this repo, it opens its own translations. To add a language, add it to `locales` in `project.inlang/settings.json`, fill in the new column, and open a pull request.

## Limitations

- Expressions with a literal instead of a variable (`{|text| :fn}`), which other inlang plugins can create, are read-only: the message-format plugin can't write them.
- You can't add, rename or delete keys. paraedit edits translations of keys that exist in at least one language.
- Only the message-format plugin's `pathPattern` files are watched for changes. Other plugins can be read and written, but changes made to their files outside paraedit aren't picked up automatically.
- Loading and saving go through `@inlang/sdk`, which writes its own helper files inside `project.inlang/` (`cache/`, `.lix/`, a `.gitignore` that ignores them, …), just like Paraglide's own tooling.
