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
    expect(read("de")).toBe(original("de"));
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
    await store.save({ key: "exempel.admin.users.remove", locale: "de", text: "Entferne {name} aus {team}" });
    expect(json("de")).toEqual({
      $schema: "https://inlang.com/schema/inlang-message-format",
      app: { title: "Paraedit-Demo" },
      exempel: { admin: { users: { remove: "Entferne {name} aus {team}" } } },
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
    const { entry } = await store.save({ key: "app.title", locale: "de", text: "Neu {x}" });
    expect(entry.cells["de"]).toEqual({ text: "Neu {x}", editable: true, variables: ["x"] });
  });

  test("messages with variants are refused and files stay untouched", async () => {
    await expect(store.save({ key: "exempel.shop.cart_count", locale: "sv", text: "x" })).rejects.toBeInstanceOf(UserError);
    for (const l of ["sv", "en", "de"]) expect(read(l)).toBe(original(l));
  });

  test("invalid syntax is refused and files stay untouched", async () => {
    await expect(store.save({ key: "app.title", locale: "sv", text: "Hej {" })).rejects.toBeInstanceOf(TextSyntaxError);
    await expect(store.save({ key: "nope", locale: "sv", text: "x" })).rejects.toBeInstanceOf(UserError);
    await expect(store.save({ key: "app.title", locale: "xx", text: "x" })).rejects.toBeInstanceOf(UserError);
    for (const l of ["sv", "en", "de"]) expect(read(l)).toBe(original(l));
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
    expect(catalog.locales).toEqual(["sv", "en", "de"]);
    expect(catalog.files).toEqual(["messages/sv.json", "messages/en.json", "messages/de.json"]);
    const greeting = catalog.entries.find((e) => e.key === "app.greeting")!;
    expect(greeting.cells["sv"]).toEqual({ text: "Hej {name}, välkommen tillbaka!", editable: true, variables: ["name"] });
    expect(greeting.cells["de"]).toBeUndefined();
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

      const ok = await put({ key: "app.title", locale: "de", text: "Hallo" });
      expect(ok.status).toBe(200);
      expect(json("de").app.title).toBe("Hallo");

      const bad = await put({ key: "app.title", locale: "de", text: "{" });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ code: "unclosed" });

      const unknown = await put({ key: "nope", locale: "de", text: "x" });
      expect(await unknown.json()).toMatchObject({ code: "unknown_key", params: { key: "nope" } });

      const variants = await put({ key: "exempel.shop.cart_count", locale: "sv", text: "x" });
      expect(await variants.json()).toMatchObject({ code: "not_editable" });

      const foreign = await put({ key: "app.title", locale: "de", text: "x" }, { origin: "https://evil.example" });
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toMatchObject({ code: "forbidden" });
      expect(json("de").app.title).toBe("Hallo");
    } finally {
      await server.close();
    }
  });
});
