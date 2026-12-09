import type { ReactNode } from "react";
import type { Declaration, Variant } from "../../shared/types.ts";
import { categoryExamples, isFallback, selectorInfo, type MessageProblem, type SelectorInfo } from "../../shared/message.ts";
import { getLocale, languageName, m } from "../i18n.ts";

/** "1, 21, 31…" for a plural category in a language. */
export function examplesText(locale: string, ordinal: boolean, category: string): string {
  const numbers = categoryExamples(locale, ordinal, category, 4);
  const shown = numbers.map((n) => n.toLocaleString(getLocale()));
  return shown.length === 4 ? `${shown.slice(0, 3).join(", ")}…` : shown.join(", ");
}

/** What a selector varies on, in words: "count of count", "value of unit". */
export function selectorText(info: SelectorInfo): string {
  const input = info.input ?? info.name;
  switch (info.kind) {
    case "plural":
      return m["variants.kind_plural"]({ input });
    case "ordinal":
      return m["variants.kind_ordinal"]({ input });
    case "value":
      // An alias of a number (countExact = count) is there for exact numbers.
      return info.name !== input ? m["variants.kind_exact"]({ input }) : m["variants.kind_value"]({ input });
    default:
      return m["variants.kind_other"]({ name: info.name });
  }
}

/**
 * Which values a variant is for, as pills: "one · 1, 21, 31…", "count = 0",
 * "unit = kg"; the fallback is "Otherwise". Selectors a variant matches anything on are left out.
 */
export function MatchLabel(props: { variant: Variant; selectors: string[]; declarations: Declaration[]; locale: string; compact?: boolean }) {
  const { variant, selectors, declarations, locale, compact } = props;
  if (isFallback(variant, selectors)) {
    return (
      <span className="inline-flex items-center rounded-full border border-dashed border-separator px-1.5 text-[11px] leading-5 text-muted" title={m["variants.otherwise_hint"]()}>
        {m["variants.otherwise"]()}
      </span>
    );
  }
  const pills: ReactNode[] = [];
  for (const s of selectors) {
    const value = variant.match[s] ?? "*";
    if (value === "*") continue;
    const info = selectorInfo(s, declarations);
    const input = info.input ?? s;
    if (info.kind === "plural" || info.kind === "ordinal") {
      const ordinal = info.kind === "ordinal";
      const examples = examplesText(locale, ordinal, value);
      pills.push(
        <span
          key={s}
          className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-1.5 text-[11px] leading-5 text-accent-soft-foreground"
          title={`${selectorText(info)}: ${value} – ${m["variants.examples"]({ examples })}`}
        >
          <span className="font-mono">{value}</span>
          {examples && <span className="opacity-70">· {compact ? examples.split(",")[0]!.replace("…", "") : examples}</span>}
        </span>,
      );
    } else {
      pills.push(
        <span key={s} className="inline-flex items-center gap-1 rounded-full bg-surface-tertiary px-1.5 text-[11px] leading-5" title={selectorText(info)}>
          {!compact && <span className="font-mono text-muted">{input}</span>}
          <span className="text-muted">=</span>
          <span className="font-mono font-medium">{value}</span>
        </span>,
      );
    }
  }
  return <span className="inline-flex flex-wrap items-center gap-1">{pills}</span>;
}

/** A problem with a message, in words. */
export function problemText(problem: MessageProblem, locale: string): string {
  switch (problem.code) {
    case "no_fallback":
      return m["problem.no_fallback"]();
    case "plural_gap":
      return m["problem.plural_gap"]({ language: languageName(locale), categories: problem.categories.join(", ") });
    case "number_on_plural":
      return m["problem.number_on_plural"]({ value: problem.value });
    case "unknown_function":
      return m["problem.unknown_function"]({ name: problem.name });
    case "relativetime_unit":
      return m["problem.relativetime_unit"]();
    case "duplicate_variant":
      return m["problem.duplicate_variant"]({ match: problem.match });
  }
}
