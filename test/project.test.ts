/**
 * Integration tests against a copy of example/: every test edits through
 * paraedit and then checks the JSON files on disk. Needs network on first run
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "paraedit-test-"));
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
  });

  test("messages with variants are refused and files stay untouched", async () => {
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
    expect(catalog.entries.find((e) => e.key === "exempel.admin.users.remove")!.cells["en"]).toBeUndefined();
    const plural = catalog.entries.find((e) => e.key === "exempel.shop.cart_count")!.cells["sv"]!;
    expect(plural.editable).toBe(false);
    expect(plural.variants).toEqual([
      { match: "countPlural=one", text: "{count} vara" },
      { match: "countPlural=other", text: "{count} varor" },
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
      expect(catalog.entries.length).toBe(11);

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
          { locale: "sv", path: "messages/sv.json", exists: true, keys: 11 },
          { locale: "en", path: "messages/en.json", exists: true, keys: 10 },
        ],
      },
    ]);
    expect(setup.suggestions).toEqual([{ pattern: "./src/locales/{locale}/common.json", found: ["en", "sv"] }]);
  });
});
