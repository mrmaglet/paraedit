import { tokenize } from "../../shared/text.ts";
import { shortLabel } from "../formatting.ts";
import { m } from "../i18n.ts";

/**
 * Displays message text: {variables} as chips (with how they're formatted, e.g.
 * "price · SEK"), markup as tags, mistakes in red. Variables not in `known` are flagged.
 */
export function MessageText(props: { text: string; known?: string[] }) {
  const { text, known } = props;
  return (
    <>
      {tokenize(text).map((t) => {
        switch (t.kind) {
          case "text":
          case "escape":
            return <span key={t.start}>{t.raw}</span>;
          case "expression": {
            const name = t.node.arg.type === "variable-reference" ? t.node.arg.name : t.raw;
            const warn = known !== undefined && !known.includes(name);
            return (
              <span key={t.start} className="var-token" data-warn={warn ? "" : undefined} title={t.raw}>
                {`{${name}}`}
                {t.node.annotation && <span className="var-fn">{shortLabel(t.node.annotation)}</span>}
              </span>
            );
          }
          case "markup": {
            const n = t.node;
            const tag = n.type === "markup-end" ? `</${n.name}>` : n.type === "markup-standalone" ? `<${n.name}/>` : `<${n.name}>`;
            return (
              <span key={t.start} className="markup-token" title={`${t.raw}\n${m["ph.markup_hint"]({ name: n.name })}`}>
                {tag}
              </span>
            );
          }
          case "error":
            return (
              <span key={t.start} className="error-token">
                {t.raw}
              </span>
            );
        }
      })}
    </>
  );
}
