import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

type Prettier = {
  format(source: string, options: Record<string, unknown>): Promise<string>;
  resolveConfig(file: string): Promise<Record<string, unknown> | null>;
  getFileInfo(file: string, options?: { ignorePath?: string }): Promise<{ ignored: boolean }>;
};

const loaded = new Map<string, Promise<Prettier | undefined>>();

/**
 * Formats a file with the Prettier installed in the user's project, if any.
 * Prettier is looked up from the file's own directory upwards, so a monorepo
 * with Prettier at the root works too. Files in .prettierignore are left alone.
 * Without Prettier, or on any error, the file keeps the SDK's formatting.
 */
export async function formatWithProjectPrettier(file: string): Promise<boolean> {
  try {
    const prettier = await loadPrettier(path.dirname(file));
    if (!prettier) return false;
    const ignorePath = findUp(path.dirname(file), ".prettierignore");
    const info = await prettier.getFileInfo(file, ignorePath ? { ignorePath } : {});
    if (info.ignored) return false;
    const config = (await prettier.resolveConfig(file)) ?? {};
    const source = fs.readFileSync(file, "utf8");
    const formatted = await prettier.format(source, { ...config, filepath: file });
    if (formatted !== source) fs.writeFileSync(file, formatted);
    return true;
  } catch (error) {
    console.warn(`paraglide-editor: could not run Prettier on ${file}: ${String(error)}`);
    return false;
  }
}

function loadPrettier(fromDir: string): Promise<Prettier | undefined> {
  let resolved: string;
  try {
    resolved = createRequire(path.join(fromDir, "noop.js")).resolve("prettier");
  } catch {
    return Promise.resolve(undefined);
  }
  let promise = loaded.get(resolved);
  if (!promise) {
    promise = import(pathToFileURL(resolved).href).then(
      (mod: { default?: Prettier } & Partial<Prettier>) =>
        (typeof mod.format === "function" ? mod : mod.default) as Prettier | undefined,
    );
    loaded.set(resolved, promise);
  }
  return promise;
}

function findUp(dir: string, name: string): string | undefined {
  for (let current = dir; ; current = path.dirname(current)) {
    const candidate = path.join(current, name);
    if (fs.existsSync(candidate)) return candidate;
    if (fs.existsSync(path.join(current, ".git")) || path.dirname(current) === current) return undefined;
  }
}
