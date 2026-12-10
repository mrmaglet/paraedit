/**
 * Finds a message in a message file and returns it exactly as it is written there:
 * the property with its name, in the file's own formatting, moved to the left margin.
 * The key's levels can be nested, dotted names, or a mix of both.
 */
export function findMessage(json: string, key: string): { text: string; line: number } | undefined {
  try {
    JSON.parse(json);
  } catch {
    return undefined;
  }
  // From here on the JSON is known to be valid, so the scan only has to find where things end.
  let at = 0;
  let found: { start: number; end: number } | undefined;
  const space = () => {
    while (/\s/.test(json[at] ?? "")) at++;
  };
  const string = (): string => {
    const start = at++;
    while (json[at] !== '"') at += json[at] === "\\" ? 2 : 1;
    return JSON.parse(json.slice(start, ++at)) as string;
  };
  /** Moves past a value. `path` is its dotted key; undefined inside a message's own structure. */
  const value = (path: string | undefined) => {
    space();
    const open = json[at];
    if (open === '"') {
      string();
    } else if (open === "{" || open === "[") {
      const close = open === "{" ? "}" : "]";
      at++;
      space();
      while (json[at] !== close) {
        if (open === "[") {
          value(undefined);
        } else {
          const start = at;
          const name = string();
          space();
          at++; // the colon
          space();
          const child = path === undefined ? undefined : path ? `${path}.${name}` : name;
          const folder = json[at] === "{";
          value(child);
          // The last one counts if a name is repeated, as in JSON.parse.
          if (child === key && !folder) found = { start, end: at };
        }
        space();
        if (json[at] === ",") at++;
        space();
      }
      at++;
    } else {
      while (/[^\s,\]}]/.test(json[at] ?? " ")) at++;
    }
  };
  value("");
  if (!found) return undefined;

  const before = json.slice(0, found.start);
  const indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))![0];
  const text = json
    .slice(found.start, found.end)
    .split(/\r?\n/)
    .map((line, i) => (i > 0 && line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
  return { text, line: before.split("\n").length };
}
