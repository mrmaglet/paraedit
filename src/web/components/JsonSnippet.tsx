import type { Snippet } from "../../shared/types.ts";
import { m } from "../i18n.ts";
import { CopyButton } from "./CopyButton.tsx";

/** A language's message as it is written in its file, to read and copy. */
export function JsonSnippet(props: { snippet: Snippet }) {
  const { file, line, text } = props.snippet;
  if (text === undefined) {
    return <p className="mt-2 rounded-lg border border-dashed border-separator px-3 py-2 text-xs text-muted">{m["record.json_absent"]({ file })}</p>;
  }
  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-separator text-xs">
      <div className="flex items-center justify-between gap-2 border-b border-separator bg-surface-secondary/60 px-3 py-1">
        <span className="min-w-0 truncate font-mono text-muted" title={file}>
          {file}:{line}
        </span>
        <CopyButton text={text} />
      </div>
      <pre className="px-3 py-2 font-mono leading-relaxed break-words whitespace-pre-wrap">{text}</pre>
    </div>
  );
}
