# paraglide-editor guide

The details behind the [README](../README.md): search syntax, adding keys, message files, message syntax and variants.

## Table or key panel

The buttons above the keys choose how you browse them. The browser remembers the choice, and nothing else changes it.

- **Table** – a row per key and a column per language. Click a key's name, or press <kbd>Alt</kbd>+<kbd>Enter</kbd> in one of its cells, to open it on a page of its own; <kbd>Esc</kbd> goes back to its row. Choosing a folder, searching or filtering also goes back to the table.
- **Key panel** – a list of the keys, with the open one beside it in all its languages. Folders, search and filters change the list, and its heading opens a menu that sorts the folders and the keys. <kbd>Esc</kbd> goes to the list, where <kbd>↑</kbd>/<kbd>↓</kbd> and <kbd>Enter</kbd> pick another key. The filter above the list works like the key column's filter in the table.

Drag the edge of the navigation panel or of the key list to resize it; the browser remembers the width.

In both, <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> opens the previous or next key.

Turn on **JSON** above an open key to see each language's message exactly as it is written in its file, with the file name and line, and copy it. It shows what is saved: a text you are typing appears there when you leave the field.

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

When the query is exactly a namespace, press <kbd>Enter</kbd> to open it as a folder. A folder shows the keys of its subfolders too; turn off *Show keys from subfolders* below the tree to see only the keys directly in it. Press <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>K</kbd> to jump to the search field, and <kbd>Ctrl</kbd>+<kbd>B</kbd> to hide or show the navigation panel. Scope, search, filter and hidden languages are kept in the URL, so reloading or sharing the link shows the same view.

## Adding keys

| Start from | The new key starts in |
| --- | --- |
| **New key** | the folder that is open |
| <kbd>N</kbd> | the folder of the selected cell, or else the folder that is open |
| <kbd>+</kbd> on a folder in the tree, or on a group in the table | that folder |
| <kbd>+</kbd> on a key | the same folder (*Next to it*), or a new level under the key (*Below it*) |
| **Create …** when a search for a key finds nothing | the path you searched for |

Write the key with a dot between levels, e.g. `admin.newarea.buttons`. Existing folders are suggested as you type, and the levels that will be created are marked *new*. Languages you leave empty show up as missing.

### One key

Choose what kind of text it is, and paraglide-editor writes the declarations, selectors and match cases for you:

- **Always the same text** – can still have variables; type `{` to add one.
- **By count** – each language gets its own plural forms. Add exact numbers, e.g. 0 for "Your cart is empty".
- **By rank** – 1st, 2nd, 3rd.
- **By value** – list the values that have their own text. All others get the *Otherwise* text.

You can change all of this later: open the key, and the same choices are at the top of the form. To vary a text on more than one variable, use *Vary…* there.

### Several at once

Write one key per row, or paste rows from a spreadsheet: the key, then one column per language. A header row with language codes is optional. If you leave a key empty, it is made from the text. Either all rows are created or, if something is wrong, none.

### Text and folder with the same name

A key can have a text and also have keys below it, but nested JSON can't express that, so one of them is written with a dotted name:

- A key below an existing text, such as `checkout.button` when `checkout` is a text, is written next to it as `"checkout.button"`.
- A text in a folder's place makes the folder's keys get dotted names in the file. They work as before, but the diff is larger, so paraglide-editor warns first.

## Renaming and deleting keys

Open a key and use the pencil (rename) or the trash can (delete) in its header. Folders have the same two icons in their header row in the table, when you hover over it.

- **A key** is renamed or deleted in every language at once. If other keys sit below it (`a` and `a.b`), they are included, and the dialog lists them first.
- **A folder** is renamed by moving every key below it to the new path, and deleted with every key below it. The dialog lists the keys.
- Renaming only touches the message files. The code that uses the old key has to be updated by you.
- It is all or nothing: if one new name is taken or not valid, nothing is changed.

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
- link more files by typing a pattern (you see which files it will read) or by picking one of the suggestions paraglide-editor finds in your project (files named after a language, or files in folders named after one);
- add a language, which creates an empty file for it in every linked location, or remove one (you choose whether its files are deleted too).

The changes are written to `settings.json`, so Paraglide uses the same files.

You can link several patterns. inlang itself merges them and, when it saves, writes every key of a language to each of that language's files, so paraglide-editor reads and saves each pattern on its own instead: a key is saved back to the file it came from, and new translations go to the file that has the key in another language. Paraglide still merges all of them when it compiles, so keep each key in one place; paraglide-editor warns when a key is in more than one.

### Changes made outside the editor

Changes made by git, your code editor or another tool are read in by themselves, and the footer says when. **Reload** in the footer reads the files again, for example if they are on a network drive that doesn't report changes. A text you are typing is kept, and replaces the one in the file when it is saved.

Before every save, paraglide-editor checks the files and reads in changes it hasn't seen yet, so it doesn't overwrite other texts. If a file can't be read, for example because of a merge conflict, nothing is saved until it is fixed.

### Syntax check

**Check** in the header opens a report of what is wrong in the files on disk, not only what the editor has loaded. The report is a page of its own (`/check`), so you can keep it in a tab next to the editor: it runs again by itself whenever the files change. Each problem has its file, line and column, and the line as it is written, with the spot marked.

It looks for what a hand edit or a merge can break, and what the editor can't show because it can't read it:

- **Errors**: files that aren't valid JSON (a trailing comma, a comment, single quotes, a missing comma…), a broken `settings.json`, values that aren't messages (numbers, `null`, `{}`), declarations, cases and placeholders the plugin can't read: an unclosed `{`, `{two words}`, `{}`, i18next's `{{name}}` and ICU's `{count, plural, …}`. The message-format plugin reads most of these without complaint, but they don't mean what they look like.
- **Warnings**: keys written twice, markup that isn't opened and closed in pairs, cases that use a selector the message doesn't list, inputs and derived variables that are declared but no longer used, and garbled characters from a wrong encoding.
- **Notes**: a list of texts where a message was expected, which the plugin splits into `key.0`, `key.1`…

A variable is unused only when no language uses it: the plugin joins a key's declarations from every file and writes them back to each. Such a variable can be removed from the check itself: **Remove input count** on its row, or **Remove all** above the list when there are several. Paraglide-editor removes it the way a save would, from every language's file, and leaves alone any that a language has started using since.

Missing and empty texts, variables that differ from the base language and Paraglide's warnings (no fallback, plural forms, unknown formatters) are not repeated here: the editor shows them on each message, and the **Missing** and **Warnings** filters gather them.

Filter by severity, language or text at the top.

## Message syntax

Cells show and take Paraglide's message syntax, just as it appears in the JSON files, highlighted as you type:

- `Hello {name}` – `{name}` is a variable; Paraglide fills it in at runtime.
- `{price: number style=currency currency=SEK}` – a variable with a formatter and its options. Paraglide compiles `number` (also `style=percent`, `style=unit unit=kilogram`, decimals, notation…), `datetime` (`dateStyle`, `timeStyle`, …), `date`, `time`, `relativetime` (`unit=day`, `numeric=auto`) and `plural`. Write `|two words|` for a value with spaces and `$name` for another variable.
- `{#link}terms{/link}`, `{#br/}` – markup, for Paraglide's `parts()` API.
- `\{` and `\}` are literal braces, `\\` is a literal backslash.

A variable that the base language doesn't have is flagged, and so is one that the base language has but the translation is missing. Typing `{` adds the closing `}` and suggests the key's variables, and mistakes in the syntax are pointed out when you leave the field or save. You don't have to type formatters: click a placeholder under a field in the form and pick how it is shown.

## Variants

A message with variants has a text per *case*, as in the JSON files (`"declarations"`, `"selectors"`, `"match"`). paraglide-editor shows the cases in words: `one · 1, 21, 31…` for a plural form with example numbers, `count = 0` for an exact number, `unit = kg` for a value, and *Otherwise* for the fallback (`*`).

- In the table, click a case to edit its text; <kbd>Enter</kbd> goes on to the next case.
- In the form, add the plural forms a language is missing, an exact number or a value with one click, remove a case, or stop varying on a variable. *Vary…* adds variation to every language at once; *Remove variation* keeps only the "otherwise" text.
- At the top of the form, change what the key varies on in every language at once: the variable's name, the exact numbers or values, or the kind of text. Before anything is written, paraglide-editor shows which texts would be removed and how the call in your code changes; it doesn't change the code itself.
- A missing translation starts from the base language's cases, adapted to the language's plural forms.
- Variables are shared by all languages of a key. paraglide-editor declares the ones the texts use and the derived ones it needs (`local countPlural = count: plural`), and removes the ones that nothing uses any more. A variable no text reads would otherwise stay a required argument of the message function in your code.
- Sorting a language column sorts messages with variants by their "otherwise" text: the message's normal sentence, which every message has.

## Interface language

paraglide-editor's own interface is in English and Swedish. By default it follows your browser's language. The globe menu in the bottom-right corner switches language, and the browser remembers the choice.

The interface is itself translated with Paraglide JS (`project.inlang/` and `messages/*.json` in this repo). So if you run paraglide-editor in a clone of this repo, it opens its own translations. To add a language, add it to `locales` in `project.inlang/settings.json`, fill in the new column, and open a pull request.

## Limitations

- Expressions with a literal instead of a variable (`{|text| :fn}`), which other inlang plugins can create, are read-only: the message-format plugin can't write them.
- You can't rename or delete keys.
- Only the message-format plugin's `pathPattern` files are watched for changes. Other plugins can be read and written, but changes made to their files outside paraglide-editor aren't picked up automatically.
- Loading and saving go through `@inlang/sdk`, which writes its own helper files inside `project.inlang/` (`cache/`, `.lix/`, a `.gitignore` that ignores them, …), just like Paraglide's own tooling.
