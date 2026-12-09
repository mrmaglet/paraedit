/** Displays message text with {variables} highlighted; variables not in `known` are flagged. */
export function MessageText(props: { text: string; known?: string[] }) {
  const { text, known } = props;
  const parts = text.split(/(\\[\\{}]|\{[^{}]*\})/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("{")) {
          const name = part.slice(1, -1).trim();
          const warn = known !== undefined && !known.includes(name);
          return (
            <span key={i} className="var-token" data-warn={warn ? "" : undefined}>
              {part}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}
