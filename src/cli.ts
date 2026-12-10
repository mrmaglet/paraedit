import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ProjectStore } from "./server/project.ts";
import { startServer } from "./server/http.ts";
import { SKIP_DIRS } from "./server/setup.ts";

const HELP = `paraglide-editor – edit Paraglide JS translations in a table in your browser

Usage:
  paraglide-editor [--project <path>] [--port <number>] [--no-open]

Options:
  -p, --project <path>  The project.inlang folder (or a folder containing it).
                        Without it, project.inlang is looked up in the current folder and below.
      --port <number>   Port to listen on (default 4747; the next free one if taken).
      --no-open         Don't open the browser.
  -h, --help            Show this help.
  -v, --version         Show the version.
`;


async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      project: { type: "string", short: "p" },
      port: { type: "string" },
      "no-open": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    strict: true,
  });

  if (values.help) return void process.stdout.write(HELP);
  if (values.version) return void console.log(readVersion());

  const projectPath = values.project ? resolveProjectArg(values.project) : findProject(process.cwd());
  const port = values.port === undefined ? 4747 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`Invalid port: ${values.port}`);

  console.log(`paraglide-editor: loading ${path.relative(process.cwd(), projectPath) || projectPath}`);
  const store = new ProjectStore(projectPath);
  const catalog = await store.load();
  for (const error of catalog.errors) console.warn(`paraglide-editor: inlang warning: ${error}`);

  const here = path.dirname(fileURLToPath(import.meta.url));
  const server = await startServer({ store, webDir: path.join(here, "web"), port });
  console.log(`paraglide-editor: ${catalog.entries.length} keys, ${catalog.locales.join(", ")}`);
  console.log(`paraglide-editor: running at ${server.url}  (Ctrl+C to quit)`);
  if (!values["no-open"]) openBrowser(server.url);

  const shutdown = () => {
    void Promise.all([server.close(), store.close()]).finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

function resolveProjectArg(arg: string): string {
  const resolved = path.resolve(arg);
  if (isProjectDir(resolved)) return resolved;
  const nested = path.join(resolved, "project.inlang");
  if (isProjectDir(nested)) return nested;
  fail(`No inlang project folder (with settings.json) found at ${resolved}`);
}

/** Breadth-first search for *.inlang directories, at most 4 levels down. */
function findProject(root: string): string {
  const found: string[] = [];
  let level = [root];
  for (let depth = 0; depth <= 4 && level.length > 0 && found.length === 0; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory()) continue;
        const full = path.join(dir, child.name);
        if (child.name.endsWith(".inlang") && isProjectDir(full)) found.push(full);
        else if (!child.name.startsWith(".") && !SKIP_DIRS.has(child.name)) next.push(full);
      }
    }
    level = next;
  }
  if (found.length === 1) return found[0]!;
  if (found.length === 0) fail("No project.inlang found here or in subfolders. Point to it with --project <path>.");
  fail(`Found several inlang projects; pick one with --project:\n${found.map((f) => `  ${path.relative(root, f)}`).join("\n")}`);
}

function isProjectDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, "settings.json"));
}

function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => console.log(`paraglide-editor: open ${url} in your browser`));
    child.unref();
  } catch {
    console.log(`paraglide-editor: open ${url} in your browser`);
  }
}

function readVersion(): string {
  const file = fileURLToPath(new URL("../package.json", import.meta.url));
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { version: string }).version;
}

function fail(message: string): never {
  console.error(`paraglide-editor: ${message}`);
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error("paraglide-editor:", error);
  process.exit(1);
});
