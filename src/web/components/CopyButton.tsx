import { useState } from "react";
import { m } from "../i18n.ts";
import { Check, Copy } from "./icons.tsx";

export function CopyButton(props: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex shrink-0 items-center gap-1 rounded px-1 text-muted hover:text-foreground"
      onClick={() => {
        void navigator.clipboard?.writeText(props.text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      {copied ? m["vars.copied"]() : m["vars.copy"]()}
    </button>
  );
}
