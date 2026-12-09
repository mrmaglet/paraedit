/**
 * Prepares the throwaway project that `bun run dev` edits: a copy of example/
 * in .dev/example (gitignored), so the committed example stays untouched.
 * The copy is kept between runs; pass --reset to start over from example/.
 */
import fs from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dir, "..");
const source = path.join(root, "example");
const target = path.join(root, ".dev", "example");

if (process.argv.includes("--reset")) fs.rmSync(target, { recursive: true, force: true });

if (!fs.existsSync(target)) {
  fs.cpSync(source, target, {
    recursive: true,
    // inlang's helper files are regenerated on load.
    filter: (src) => !/[\\/]project\.inlang[\\/](cache|\.lix)$/.test(src),
  });
  console.log(`dev project: copied example/ to ${path.relative(root, target)}/`);
}
