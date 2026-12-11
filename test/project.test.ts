/**
 * Integration tests against a copy of example/: every test edits through
 * paraglide-editor and then checks the JSON files on disk. Needs network on first run
 * (inlang loads its plugins from jsDelivr).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectStore, UserError } from "../src/server/project.ts";
import { startServer } from "../src/server/http.ts";
import { TextSyntaxError } from "../src/shared/text.ts";
import { applySetup, readSetup } from "../src/server/setup.ts";
import { shape, toCreate } from "../src/shared/create.ts";
import { changeVariation, entryBundle, readVariation } from "../src/shared/revise.ts";
import type { SetupAction } from "../src/shared/types.ts";

const EXAMPLE = path.join(import.meta.dir, "..", "example");
const REPO_PRETTIER = path.join(import.meta.dir, "..", "node_modules", "prettier");

let dir: string;
let store: ProjectStore;

const file = (locale: string) => path.join(dir, "messages", `${locale}.json`);
const read = (locale: string) => fs.readFileSync(file(locale), "utf8");
const json = (locale: string) => JSON.parse(read(locale)) as Record<string, any>;
const original = (locale: string) => fs.readFileSync(path.join(EXAMPLE, "messages", `${locale}.json`), "utf8");

/** Lines that differ between two texts of the same length in lines. */
function changedLines(a: string, b: string): string[] {
  const al = a.split("\n");
  const bl = b.split("\n");
  if (al.length !== bl.length) return [`line count ${al.length} → ${bl.length}`];
  return bl.filter((line, i) => line !== al[i]);
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "paraglide-editor-test-"));
  fs.cpSync(EXAMPLE, dir, { recursive: true });
  store = new ProjectStore(path.join(dir, "project.inlang"));
  await store.load();
});

afterEach(async () => {
  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("saving", () => {
  test("updating one text changes exactly that line", async () => {
    await store.save({ key: "exempel.admin.settings.save", locale: "en", text: "Save" });
    expect(changedLines(original("en"), read("en"))).toEqual([`        "save": "Save"`]);
    expect(read("sv")).toBe(original("sv"));
  });

  test("variables and unicode are written as Paraglide syntax", async () => {
    await store.save({ key: "app.greeting", locale: "sv", text: "Hallå {name}, du har {count} nya – välkommen!" });
    expect(json("sv").app.greeting).toBe("Hallå {name}, du har {count} nya – välkommen!");
  });

  test("escaped braces round trip through the file", async () => {
    await store.save({ key: "app.escaped", locale: "en", text: "Type \\{name\\} and a \\\\ backslash" });
    // On disk the JSON string holds the message syntax, i.e. backslash escapes.
    expect(json("en").app.escaped).toBe("Type \\{name\\} and a \\\\ backslash");
    // A fresh load reads the same text back.
    const fresh = new ProjectStore(path.join(dir, "project.inlang"));
    const catalog = await fresh.load();
    await fresh.close();
    const cell = catalog.entries.find((e) => e.key === "app.escaped")!.cells["en"]!;
    expect(cell.text).toBe("Type \\{name\\} and a \\\\ backslash");
    expect(cell.variables).toEqual([]);
  });

  test("a missing translation is created in the nested structure", async () => {
    await store.save({ key: "exempel.admin.users.remove", locale: "en", text: "Remove {name} from {team}" });
    expect(json("en").exempel.admin.users).toEqual({
      title: "Users",
      invite: "Invite {mail}",
      remove: "Remove {name} from {team}",
    });
  });

  test("a locale without a file gets one", async () => {
    const settingsFile = path.join(dir, "project.inlang", "settings.json");
    const settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
    settings.locales.push("fr");
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    expect(await store.reloadIfChanged()).toBe(true);
    await store.save({ key: "app.title", locale: "fr", text: "Démo" });
    expect(json("fr").app.title).toBe("Démo");
  });

  test("empty text is saved as an empty string", async () => {
    await store.save({ key: "flat_key", locale: "en", text: "" });
    expect(json("en").flat_key).toBe("");
  });

  test("returns the updated entry", async () => {
    const { entry } = await store.save({ key: "app.title", locale: "en", text: "New {x}" });
    expect(entry.cells["en"]).toEqual({ text: "New {x}", editable: true, variables: ["x"] });
    expect(entry.declarations).toContainEqual({ type: "input-variable", name: "x" });
  });

  test("plain text for a message with variants is refused and files stay untouched", async () => {
    await expect(store.save({ key: "exempel.shop.cart_count", locale: "sv", text: "x" })).rejects.toBeInstanceOf(UserError);
    for (const l of ["sv", "en"]) expect(read(l)).toBe(original(l));
  });

  test("invalid syntax is refused and files stay untouched", async () => {
    await expect(store.save({ key: "app.title", locale: "sv", text: "Hej {" })).rejects.toBeInstanceOf(TextSyntaxError);
    await expect(store.save({ key: "nope", locale: "sv", text: "x" })).rejects.toBeInstanceOf(UserError);
    await expect(store.save({ key: "app.title", locale: "xx", text: "x" })).rejects.toBeInstanceOf(UserError);
    for (const l of ["sv", "en"]) expect(read(l)).toBe(original(l));
  });

  test("the variant message keeps its structure when a neighbour is edited", async () => {
    await store.save({ key: "exempel.shop.checkout", locale: "sv", text: "Gå till kassan" });
    expect(json("sv").exempel.shop.cart_count).toEqual(JSON.parse(original("sv")).exempel.shop.cart_count);
    expect(changedLines(original("sv"), read("sv"))).toEqual([`      "checkout": "Gå till kassan"`]);
  });
});

describe("reading", () => {
  test("catalog shape", () => {
    const { catalog } = store;
    expect(catalog.baseLocale).toBe("sv");
    expect(catalog.locales).toEqual(["sv", "en"]);
    expect(catalog.files).toEqual(["messages/sv.json", "messages/en.json"]);
    expect(catalog.patterns).toEqual(["./messages/{locale}.json"]);
    const greeting = catalog.entries.find((e) => e.key === "app.greeting")!;
    expect(greeting.cells["sv"]).toEqual({ text: "Hej {name}, välkommen tillbaka!", editable: true, variables: ["name"] });
    expect(greeting.declarations).toEqual([{ type: "input-variable", name: "name" }]);
    expect(catalog.entries.find((e) => e.key === "exempel.admin.users.remove")!.cells["en"]).toBeUndefined();
    const plural = catalog.entries.find((e) => e.key === "exempel.shop.cart_count")!.cells["sv"]!;
    expect(plural.editable).toBe(true);
    expect(plural.selectors).toEqual(["countPlural"]);
    expect(plural.variables).toEqual(["count"]);
    expect(plural.variants).toEqual([
      { match: { countPlural: "one" }, text: "{count} vara" },
      { match: { countPlural: "other" }, text: "{count} varor" },
    ]);
  });
});

describe("watching", () => {
  test("own saves do not count as external changes", async () => {
    await store.save({ key: "app.title", locale: "sv", text: "Ny titel" });
    expect(await store.reloadIfChanged()).toBe(false);
  });

  test("external edits are picked up", async () => {
    const data = json("en");
    data.app.title = "Changed on disk";
    fs.writeFileSync(file("en"), JSON.stringify(data, null, 2));
    expect(await store.reloadIfChanged()).toBe(true);
    expect(store.catalog.entries.find((e) => e.key === "app.title")!.cells["en"]!.text).toBe("Changed on disk");
    expect(await store.reloadIfChanged()).toBe(false);
  });
});

describe("changes by others while editing", () => {
  test("a save keeps an external edit that wasn't read yet, and reports the reload", async () => {
    let reloads = 0;
    store.onReload = () => void reloads++;
    const data = json("en");
    data.flat_key = "Changed on disk";
    fs.writeFileSync(file("en"), JSON.stringify(data, null, 2));
    await store.save({ key: "app.title", locale: "en", text: "Mine" });
    expect(json("en").flat_key).toBe("Changed on disk");
    expect(json("en").app.title).toBe("Mine");
    expect(store.catalog.entries.find((e) => e.key === "flat_key")!.cells["en"]!.text).toBe("Changed on disk");
    expect(reloads).toBe(1);
  });

  test("creating a key keeps it too", async () => {
    const data = json("en");
    data.flat_key = "Changed on disk";
    fs.writeFileSync(file("en"), JSON.stringify(data, null, 2));
    await store.create({ keys: [{ key: "app.fresh", messages: { en: { selectors: [], variants: [{ match: {}, text: "New" }] } } }] });
    expect(json("en").flat_key).toBe("Changed on disk");
    expect(json("en").app.fresh).toBe("New");
  });

  test("nothing is saved over a file that can't be read, and it works again once fixed", async () => {
    const broken = original("en").slice(0, 200);
    fs.writeFileSync(file("en"), broken);
    await expect(store.save({ key: "app.title", locale: "en", text: "Mine" })).rejects.toMatchObject({ code: "reload_failed" });
    await expect(store.reload()).rejects.toMatchObject({ code: "reload_failed" });
    expect(read("en")).toBe(broken);
    fs.writeFileSync(file("en"), original("en"));
    await store.save({ key: "app.title", locale: "en", text: "Mine" });
    expect(json("en").app.title).toBe("Mine");
  }, 60_000);
});

describe("removing unused variables", () => {
  const withStale = () => {
    const sv = json("sv");
    sv.demo.cart_count[0].declarations.push("input countor");
    fs.writeFileSync(file("sv"), `${JSON.stringify(sv, null, 2)}\n`);
  };

  test("a declaration no language uses goes from the files, and the check no longer finds it", async () => {
    withStale();
    expect((await store.check()).issues.filter((i) => i.code === "unused_input").map((i) => i.params?.["name"])).toEqual(["countor"]);
    const result = await store.removeUnused({ variables: [{ key: "demo.cart_count", name: "countor" }] });
    expect(result.removed).toBe(1);
    expect(json("sv").demo.cart_count[0].declarations).toEqual(["input count", "local countExact = count", "local countPlural = count: plural"]);
    expect(json("en").demo.cart_count[0].declarations).not.toContain("input countor");
    expect((await store.check()).issues).toEqual([]);
  });

  test("a variable still in use is left alone", async () => {
    const before = [read("en"), read("sv")];
    const result = await store.removeUnused({ variables: [{ key: "demo.cart_count", name: "count" }, { key: "demo.cart_count", name: "gone" }] });
    expect(result.removed).toBe(0);
    expect([read("en"), read("sv")]).toEqual(before);
  });
});

describe("snippets", () => {
  test("show the message as written in each file, and follow a save", async () => {
    const snippets = store.snippets("exempel.shop.cart_count");
    expect(snippets["sv"]!.file).toBe("messages/sv.json");
    expect(original("sv").split("\n")[snippets["sv"]!.line! - 1]).toContain('"cart_count": [');
    expect(JSON.parse(`{${snippets["sv"]!.text}}`)).toEqual({ cart_count: json("sv").exempel.shop.cart_count });

    expect(store.snippets("exempel.admin.users.remove")["en"]).toEqual({ file: "messages/en.json" });
    await store.save({ key: "exempel.admin.users.remove", locale: "en", text: "Remove {name}" });
    expect(store.snippets("exempel.admin.users.remove")["en"]!.text).toBe('"remove": "Remove {name}"');
    expect(() => store.snippets("nope")).toThrow(UserError);
  });
});

describe("prettier", () => {
  test("changed files are formatted with the project's Prettier and config", async () => {
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.symlinkSync(REPO_PRETTIER, path.join(dir, "node_modules", "prettier"), "dir");
    fs.writeFileSync(path.join(dir, ".prettierrc"), JSON.stringify({ useTabs: true }));
    await store.save({ key: "app.title", locale: "en", text: "Tabbed" });
    expect(read("en")).toContain('\t"app": {\n\t\t"title": "Tabbed"');
    // Untouched files are not formatted.
    expect(read("sv")).toBe(original("sv"));
  });

  test(".prettierignore is respected", async () => {
    fs.mkdirSync(path.join(dir, "node_modules"));
    fs.symlinkSync(REPO_PRETTIER, path.join(dir, "node_modules", "prettier"), "dir");
    fs.writeFileSync(path.join(dir, ".prettierrc"), JSON.stringify({ useTabs: true }));
    fs.writeFileSync(path.join(dir, ".prettierignore"), "messages/\n");
    await store.save({ key: "app.title", locale: "en", text: "Spaces" });
    expect(read("en")).not.toContain("\t");
  });
});

describe("http", () => {
  test("catalog, save, validation and local-only guard", async () => {
    const server = await startServer({ store, webDir: undefined, port: 0 });
    try {
      const catalog = await (await fetch(`${server.url}/api/catalog`)).json();
      expect(catalog.entries.length).toBe(19);

      const put = (body: unknown, headers: Record<string, string> = {}) =>
        fetch(`${server.url}/api/messages`, {
          method: "PUT",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
        });

      const ok = await put({ key: "app.title", locale: "en", text: "Hello" });
      expect(ok.status).toBe(200);
      expect(json("en").app.title).toBe("Hello");

      const bad = await put({ key: "app.title", locale: "en", text: "{" });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ code: "unclosed" });

      const snippets = await (await fetch(`${server.url}/api/snippets?key=app.title`)).json();
      expect(snippets.en).toMatchObject({ file: "messages/en.json", text: '"title": "Hello"' });
      expect((await fetch(`${server.url}/api/snippets?key=nope`)).status).toBe(400);
      const before = store.catalog.revision;
      const reloaded = await (await fetch(`${server.url}/api/reload`, { method: "POST" })).json();
      expect(reloaded.revision).toBeGreaterThan(before);

      const unknown = await put({ key: "nope", locale: "en", text: "x" });
      expect(await unknown.json()).toMatchObject({ code: "unknown_key", params: { key: "nope" } });

      const variants = await put({ key: "exempel.shop.cart_count", locale: "sv", text: "x" });
      expect(await variants.json()).toMatchObject({ code: "not_editable" });

      const foreign = await put({ key: "app.title", locale: "en", text: "x" }, { origin: "https://evil.example" });
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toMatchObject({ code: "forbidden" });
      expect(json("en").app.title).toBe("Hello");
    } finally {
      await server.close();
    }
  });
});

describe("linking files", () => {
  const settingsFile = () => path.join(dir, "project.inlang", "settings.json");
  const settings = () => JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
  const link = async (action: SetupAction) => store.change(() => applySetup(store.projectPath, action));

  test("a second pathPattern is loaded apart: saves only touch the file that holds the key", async () => {
    fs.mkdirSync(path.join(dir, "ui"));
    fs.writeFileSync(path.join(dir, "ui", "sv.json"), `{\n  "button": { "ok": "OK" }\n}\n`);
    await link({ action: "add_pattern", pattern: "ui/{locale}.json" });
    expect(settings()["plugin.inlang.messageFormat"].pathPattern).toEqual(["./messages/{locale}.json", "./ui/{locale}.json"]);
    expect(store.catalog.patterns).toEqual(["./messages/{locale}.json", "./ui/{locale}.json"]);
    const ok = store.catalog.entries.find((e) => e.key === "button.ok")!;
    expect(ok.source).toBe("./ui/{locale}.json");

    await store.save({ key: "button.ok", locale: "en", text: "Okay" });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "ui", "en.json"), "utf8")).button.ok).toBe("Okay");
    expect(read("en")).toBe(original("en"));
    expect(read("sv")).toBe(original("sv"));

    await store.save({ key: "app.title", locale: "en", text: "Demo" });
    expect(json("en").app.title).toBe("Demo");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "ui", "en.json"), "utf8")).app).toBeUndefined();

    await link({ action: "remove_pattern", pattern: "./ui/{locale}.json" });
    expect(settings()["plugin.inlang.messageFormat"].pathPattern).toBe("./messages/{locale}.json");
    expect(store.catalog.entries.some((e) => e.key === "button.ok")).toBe(false);
  }, 60_000);

  test("patterns are validated", async () => {
    await expect(link({ action: "add_pattern", pattern: "ui/messages.json" })).rejects.toMatchObject({ code: "invalid_pattern" });
    await expect(link({ action: "add_pattern", pattern: "./messages/{locale}.json" })).rejects.toMatchObject({ code: "duplicate_pattern" });
    await expect(link({ action: "remove_pattern", pattern: "./messages/{locale}.json" })).rejects.toMatchObject({ code: "last_pattern" });
  });

  test("adding a language creates its files; removing it keeps or deletes them", async () => {
    await link({ action: "add_locale", locale: "pt_br" });
    expect(settings().locales).toEqual(["sv", "en", "pt-BR"]);
    expect(json("pt-BR")).toEqual({ $schema: "https://inlang.com/schema/inlang-message-format" });
    expect(store.catalog.locales).toContain("pt-BR");
    await expect(link({ action: "remove_locale", locale: "sv" })).rejects.toMatchObject({ code: "base_locale" });
    await link({ action: "remove_locale", locale: "pt-BR" });
    expect(settings().locales).toEqual(["sv", "en"]);
    expect(fs.existsSync(file("pt-BR"))).toBe(true);

    await link({ action: "add_locale", locale: "de" });
    expect(fs.existsSync(file("de"))).toBe(true);
    await link({ action: "remove_locale", locale: "de", deleteFiles: true });
    expect(settings().locales).toEqual(["sv", "en"]);
    expect(fs.existsSync(file("de"))).toBe(false);
  }, 60_000);

  test("setup lists files and suggests unlinked ones", () => {
    fs.mkdirSync(path.join(dir, "src", "locales", "en"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "locales", "sv"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "locales", "en", "common.json"), "{}");
    fs.writeFileSync(path.join(dir, "src", "locales", "sv", "common.json"), "{}");
    fs.writeFileSync(path.join(dir, "package.json"), "{}");
    const setup = readSetup(store.projectPath);
    expect(setup.patterns).toEqual([
      {
        pattern: "./messages/{locale}.json",
        files: [
          { locale: "sv", path: "messages/sv.json", exists: true, keys: 19 },
          { locale: "en", path: "messages/en.json", exists: true, keys: 18 },
        ],
      },
    ]);
    expect(setup.suggestions).toEqual([{ pattern: "./src/locales/{locale}/common.json", found: ["en", "sv"] }]);
  });
});

describe("variants, formatters and variables", () => {
  const entry = (key: string) => store.catalog.entries.find((e) => e.key === key)!;

  test("a formatted placeholder is saved in the plugin's syntax", async () => {
    await store.save({ key: "exempel.shop.checkout", locale: "sv", text: "Betala {total: number style=currency currency=SEK}" });
    expect(json("sv").exempel.shop.checkout).toBe("Betala {total: number style=currency currency=SEK}");
    expect(entry("exempel.shop.checkout").cells["sv"]!.variables).toEqual(["total"]);
  });

  test("one variant's text changes, the rest of the message stays", async () => {
    const before = JSON.parse(original("sv")).exempel.shop.cart_count;
    await store.save({
      key: "exempel.shop.cart_count",
      messages: {
        sv: {
          selectors: ["countPlural"],
          variants: [
            { match: { countPlural: "one" }, text: "{count} sak" },
            { match: { countPlural: "other" }, text: "{count} varor" },
          ],
        },
      },
    });
    const after = json("sv").exempel.shop.cart_count;
    expect(after[0].declarations).toEqual(before[0].declarations);
    expect(after[0].match).toEqual({ "countPlural=one": "{count} sak", "countPlural=other": "{count} varor" });
    expect(read("en")).toBe(original("en"));
  });

  test("a plain message becomes a plural in every language, like Paraglide's own files", async () => {
    await store.save({
      key: "exempel.admin.users.invite",
      declarations: [
        { type: "input-variable", name: "mail" },
        { type: "input-variable", name: "count" },
        { type: "local-variable", name: "countExact", value: { type: "expression", arg: { type: "variable-reference", name: "count" } } },
        {
          type: "local-variable",
          name: "countPlural",
          value: { type: "expression", arg: { type: "variable-reference", name: "count" }, annotation: { type: "function-reference", name: "plural", options: [] } },
        },
      ],
      messages: {
        en: {
          selectors: ["countExact", "countPlural"],
          variants: [
            { match: { countExact: "0", countPlural: "*" }, text: "Nobody to invite" },
            { match: { countExact: "*", countPlural: "one" }, text: "Invite {mail}" },
            { match: { countExact: "*", countPlural: "*" }, text: "Invite {count} people" },
          ],
        },
      },
    });
    expect(json("en").exempel.admin.users.invite).toEqual([
      {
        // Shared by the key: Swedish uses {email}.
        declarations: ["input count", "input email", "input mail", "local countExact = count", "local countPlural = count: plural"],
        selectors: ["countExact", "countPlural"],
        match: {
          "countExact=0, countPlural=*": "Nobody to invite",
          "countExact=*, countPlural=one": "Invite {mail}",
          "countExact=*, countPlural=*": "Invite {count} people",
        },
      },
    ]);
    // The other language stays a plain string.
    expect(json("sv").exempel.admin.users.invite).toBe(JSON.parse(original("sv")).exempel.admin.users.invite);
    const cell = entry("exempel.admin.users.invite").cells["en"]!;
    expect(cell.variants?.[0]).toEqual({ match: { countExact: "0", countPlural: "*" }, text: "Nobody to invite" });
    expect(cell.text).toBe("Invite {count} people");

    // A fresh load reads it back the same.
    const fresh = new ProjectStore(path.join(dir, "project.inlang"));
    const catalog = await fresh.load();
    await fresh.close();
    expect(catalog.entries.find((e) => e.key === "exempel.admin.users.invite")!.cells["en"]).toEqual(cell);
  });

  test("removing the variation drops derived variables, so the files are plain strings again", async () => {
    await store.save({
      key: "exempel.shop.cart_count",
      messages: {
        sv: { selectors: [], variants: [{ match: {}, text: "{count} varor" }] },
        en: { selectors: [], variants: [{ match: {}, text: "{count} items" }] },
      },
    });
    expect(json("sv").exempel.shop.cart_count).toBe("{count} varor");
    expect(json("en").exempel.shop.cart_count).toBe("{count} items");
    expect(entry("exempel.shop.cart_count").declarations).toEqual([{ type: "input-variable", name: "count" }]);
  });

  test("renaming the variable and going back to one text change every language's file", async () => {
    const key = "demo.cart_count";
    const entry = () => store.catalog.entries.find((e) => e.key === key)!;
    const change = async (to: Parameters<typeof changeVariation>[2]) => {
      const bundle = entryBundle(entry());
      const next = changeVariation(bundle, readVariation(bundle)!, to).bundle;
      await store.save({ key, messages: next.messages, declarations: next.declarations });
    };
    const before = json("sv").demo;
    await change({ kind: "plural", input: "total", values: [], exact: ["0"] });
    for (const locale of ["sv", "en"]) {
      expect(json(locale).demo.cart_count).toEqual(JSON.parse(JSON.stringify(JSON.parse(original(locale)).demo.cart_count).replaceAll("count", "total")));
    }
    expect({ ...json("sv").demo, cart_count: before.cart_count }).toEqual(before);
    await change({ kind: "plain", input: "", values: [], exact: [] });
    expect(json("sv").demo.cart_count).toBe("Du har {total} varor i varukorgen.");
    expect(entry().declarations).toEqual([{ type: "input-variable", name: "total" }]);
  });

  test("malformed messages are refused and files stay untouched", async () => {
    const bad = [
      { sv: { selectors: [], variants: [] } },
      { sv: { selectors: [], variants: [{ match: {}, text: "a" }, { match: {}, text: "b" }] } },
      { sv: { selectors: ["unit"], variants: [{ match: { unit: "kg" }, text: "a" }, { match: { unit: "kg" }, text: "b" }] } },
      { sv: { selectors: ["två ord"], variants: [{ match: {}, text: "a" }] } },
    ];
    for (const messages of bad) {
      await expect(store.save({ key: "app.title", messages: messages as never })).rejects.toBeInstanceOf(UserError);
    }
    await expect(store.save({ key: "app.title", messages: { sv: { selectors: [], variants: [{ match: {}, text: "{x: }" }] } } })).rejects.toBeInstanceOf(TextSyntaxError);
    for (const l of ["sv", "en"]) expect(read(l)).toBe(original(l));
  });
});

describe("creating keys", () => {
  const entry = (key: string) => store.catalog.entries.find((e) => e.key === key);
  const text = (t: string) => ({ selectors: [], variants: [{ match: {}, text: t }] });
  const files = () => ["sv", "en"].map(read);
  const untouched = () => expect(files()).toEqual(["sv", "en"].map(original));

  test("several keys at once, with new levels, only add lines", async () => {
    const { entries } = await store.create({
      keys: [
        { key: "admin.newarea.buttons", messages: { sv: text("Knappar"), en: text("Buttons") } },
        { key: "admin.newarea.deep.title", messages: { sv: text("Hej {name}") } },
        { key: "exempel.shop.pay", messages: { sv: text("Betala") } },
      ],
    });
    expect(entries.map((e) => e.key).sort()).toEqual(["admin.newarea.buttons", "admin.newarea.deep.title", "exempel.shop.pay"]);
    expect(json("sv").admin).toEqual({ newarea: { buttons: "Knappar", deep: { title: "Hej {name}" } } });
    expect(json("en").admin).toEqual({ newarea: { buttons: "Buttons" } });
    expect(json("sv").exempel.shop.pay).toBe("Betala");
    expect(entry("admin.newarea.deep.title")!.declarations).toEqual([{ type: "input-variable", name: "name" }]);
    // Every old line is still there, in order (a comma may have been added).
    const lines = read("sv").split("\n").map((l) => l.replace(/,$/, ""));
    let at = 0;
    for (const line of original("sv").trimEnd().split("\n").map((l) => l.replace(/,$/, ""))) {
      at = lines.indexOf(line, at) + 1;
      expect(at).toBeGreaterThan(0);
    }
    expect(await store.reloadIfChanged()).toBe(false);
    // And it can be edited like any other key.
    await store.save({ key: "admin.newarea.deep.title", locale: "en", text: "Hi {name}" });
    expect(json("en").admin.newarea.deep.title).toBe("Hi {name}");
  }, 60_000);

  test("a plural with an exact number is written like Paraglide's own files", async () => {
    const shaped = shape({ declarations: [], messages: { sv: text("{count} varor"), en: text("") } }, { kind: "plural", input: "count", values: [], exact: ["0"] });
    await store.create({ keys: [toCreate("shop.left", shaped, "sv")] });
    expect(json("sv").shop.left).toEqual([
      {
        declarations: ["input count", "local countPlural = count: plural", "local countExact = count"],
        selectors: ["countExact", "countPlural"],
        match: { "countExact=0, countPlural=*": "", "countExact=*, countPlural=one": "{count} varor", "countExact=*, countPlural=*": "{count} varor" },
      },
    ]);
    expect(read("en")).toBe(original("en"));
  }, 60_000);

  test("a key below a text, and a text in a folder's place, keep every key", async () => {
    const before = store.catalog.entries.map((e) => e.key);
    await store.create({ keys: [{ key: "exempel.shop.checkout.button", messages: { sv: text("Knapp") } }] });
    expect(json("sv").exempel.shop).toMatchObject({ checkout: "Till kassan", "checkout.button": "Knapp" });
    await store.create({ keys: [{ key: "exempel.admin", messages: { sv: text("Admin") } }] });
    expect(store.catalog.entries.map((e) => e.key).sort()).toEqual([...before, "exempel.shop.checkout.button", "exempel.admin"].sort());
    expect(entry("exempel.admin.users.title")!.cells["sv"]!.text).toBe("Användare");
  }, 60_000);

  test("all or nothing: one bad key leaves the files alone", async () => {
    const good = { key: "a.good", messages: { sv: text("x") } };
    const create = (...keys: unknown[]) => store.create({ keys: keys as never });
    await expect(create(good, { key: "app.title", messages: { sv: text("x") } })).rejects.toMatchObject({ code: "duplicate_key", params: { key: "app.title" } });
    await expect(create(good, good)).rejects.toMatchObject({ code: "duplicate_key" });
    await expect(create(good, { key: "a..b", messages: { sv: text("x") } })).rejects.toMatchObject({ code: "invalid_key" });
    await expect(create(good, { key: "a.b", messages: { xx: text("x") } })).rejects.toMatchObject({ code: "unknown_locale" });
    await expect(create(good, { key: "a.b", messages: {} })).rejects.toMatchObject({ code: "invalid_message" });
    await expect(create(good, { key: "a.b", messages: { sv: text("{") } })).rejects.toBeInstanceOf(TextSyntaxError);
    await expect(store.create({ keys: [good], source: "./nope/{locale}.json" })).rejects.toMatchObject({ code: "unknown_pattern" });
    untouched();
    expect(entry("a.good")).toBeUndefined();
  }, 60_000);

  test("over http, to the chosen files", async () => {
    fs.mkdirSync(path.join(dir, "ui"));
    fs.writeFileSync(path.join(dir, "ui", "sv.json"), `{\n  "button": { "ok": "OK" }\n}\n`);
    await store.change(() => applySetup(store.projectPath, { action: "add_pattern", pattern: "ui/{locale}.json" }));
    const server = await startServer({ store, webDir: undefined, port: 0 });
    try {
      const post = (body: unknown) => fetch(`${server.url}/api/keys`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const ok = await post({ keys: [{ key: "button.cancel", messages: { sv: text("Avbryt") } }], source: "./ui/{locale}.json" });
      expect(await ok.json()).toMatchObject({ entries: [{ key: "button.cancel", source: "./ui/{locale}.json" }] });
      expect(JSON.parse(fs.readFileSync(path.join(dir, "ui", "sv.json"), "utf8")).button).toEqual({ ok: "OK", cancel: "Avbryt" });
      untouched();
      for (const bad of [{}, { keys: [] }, { keys: [{ key: 1 }] }, { keys: [{ key: "a", messages: [] }] }]) {
        const res = await post(bad);
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ code: "bad_request" });
      }
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("renaming and removing keys", () => {
  const keys = () => store.catalog.entries.map((e) => e.key);
  const untouched = () => expect(["sv", "en"].map(read)).toEqual(["sv", "en"].map(original));

  test("a key is renamed in every language, with its variables and variants", async () => {
    const before = store.catalog.entries.find((e) => e.key === "exempel.shop.cart_count")!;
    await store.rename({ renames: [{ from: "exempel.shop.cart_count", to: "exempel.shop.basket" }] });
    expect(keys()).not.toContain("exempel.shop.cart_count");
    const after = store.catalog.entries.find((e) => e.key === "exempel.shop.basket")!;
    expect(after.cells).toEqual(before.cells);
    expect(after.declarations).toEqual(before.declarations);
    expect(json("en").exempel.shop.basket).toBeDefined();
    expect(json("en").exempel.shop.cart_count).toBeUndefined();
    expect(json("sv").exempel.shop.basket).toBeDefined();
  }, 60_000);

  test("a folder is renamed by moving every key below it", async () => {
    const moved = keys().filter((k) => k.startsWith("exempel.admin."));
    expect(moved.length).toBeGreaterThan(1);
    const { renamed } = await store.rename({ renames: moved.map((from) => ({ from, to: from.replace("exempel.admin.", "exempel.manage.") })) });
    expect(renamed).toBe(moved.length);
    expect(keys().filter((k) => k.startsWith("exempel.admin."))).toEqual([]);
    expect(json("en").exempel.admin).toBeUndefined();
    expect(json("en").exempel.manage.users.title).toBe("Users");
  }, 60_000);

  test("keys can swap names", async () => {
    const a = store.catalog.entries.find((e) => e.key === "app.title")!.cells["en"]!.text;
    const b = store.catalog.entries.find((e) => e.key === "flat_key")!.cells["en"]!.text;
    await store.rename({ renames: [{ from: "app.title", to: "flat_key" }, { from: "flat_key", to: "app.title" }] });
    expect(json("en").flat_key).toBe(a);
    expect(json("en").app.title).toBe(b);
  }, 60_000);

  test("refused renames leave the files alone", async () => {
    await expect(store.rename({ renames: [{ from: "app.title", to: "flat_key" }] })).rejects.toMatchObject({ code: "duplicate_key" });
    await expect(store.rename({ renames: [{ from: "app.title", to: "bad key!" }] })).rejects.toMatchObject({ code: "invalid_key" });
    await expect(store.rename({ renames: [{ from: "nope", to: "x" }] })).rejects.toMatchObject({ code: "unknown_key" });
    await expect(store.rename({ renames: [{ from: "app.title", to: "x" }, { from: "app.greeting", to: "x" }] })).rejects.toMatchObject({ code: "duplicate_key" });
    untouched();
    expect(keys()).toContain("app.title");
  }, 60_000);

  test("a key is removed from every language, and a folder with all its keys", async () => {
    await store.removeKeys({ keys: ["flat_key"] });
    expect(keys()).not.toContain("flat_key");
    expect(json("en").flat_key).toBeUndefined();
    const folder = keys().filter((k) => k.startsWith("exempel."));
    await store.removeKeys({ keys: folder });
    expect(json("en").exempel).toBeUndefined();
    expect(json("sv").exempel).toBeUndefined();
    expect(json("en").app.title).toBe("paraglide-editor demo");
  }, 60_000);

  test("removing an unknown key changes nothing", async () => {
    await expect(store.removeKeys({ keys: ["flat_key", "nope"] })).rejects.toMatchObject({ code: "unknown_key" });
    untouched();
  }, 60_000);

  test("over http", async () => {
    const server = await startServer({ store, webDir: undefined, port: 0 });
    try {
      const post = (url: string, body: unknown) => fetch(`${server.url}/api/keys/${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(await (await post("rename", { renames: [{ from: "flat_key", to: "flat" }] })).json()).toMatchObject({ renamed: 1 });
      expect(await (await post("remove", { keys: ["flat"] })).json()).toMatchObject({ removed: 1 });
      for (const [url, bad] of [["rename", {}], ["rename", { renames: [{ from: 1 }] }], ["remove", {}], ["remove", { keys: [1] }]] as const) {
        const res = await post(url, bad);
        expect(res.status).toBe(400);
      }
    } finally {
      await server.close();
    }
  }, 60_000);
});
