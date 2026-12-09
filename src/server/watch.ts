import fs from "node:fs";
import path from "node:path";

/**
 * Watches a set of files by watching their directories (so files that are
 * created, or replaced by editors that write a new file, are noticed too).
 * Calls `onChange` once per burst of events.
 */
export function watchFiles(files: string[], onChange: () => void, delayMs = 150): () => void {
  const byDir = new Map<string, Set<string>>();
  for (const file of files) {
    const dir = path.dirname(file);
    if (!byDir.has(dir)) byDir.set(dir, new Set());
    byDir.get(dir)!.add(path.basename(file));
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, delayMs);
  };

  const watchers: fs.FSWatcher[] = [];
  for (const [dir, names] of byDir) {
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (filename === null || names.has(filename.toString())) trigger();
      });
      watcher.on("error", () => undefined);
      watchers.push(watcher);
    } catch {
      // The directory does not exist (yet); nothing to watch there.
    }
  }

  return () => {
    clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}
