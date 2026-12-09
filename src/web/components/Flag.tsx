/**
 * Flat flags from flag-icons (MIT, https://github.com/lipis/flag-icons).
 * Each SVG is a separate asset the browser fetches only when it is shown.
 */
import { languageName } from "../i18n.ts";

const files = import.meta.glob<string>("../../../node_modules/flag-icons/flags/4x3/*.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

const FLAGS = new Map(Object.entries(files).map(([file, url]) => [file.slice(file.lastIndexOf("/") + 1, -4), url]));

/**
 * Languages whose code is not the code of the country we show for them, e.g.
 * "en" (not Eritrea's "er"), "sv" (El Salvador is "sv"!), "da" (no country "da").
 * Regional flags (es-ct, gb-wls, …) are flag-icons' own codes.
 */
const LANGUAGE_FLAG: Record<string, string> = {
  af: "za", am: "et", ar: "sa", az: "az", be: "by", bn: "bd", bs: "ba", ca: "es-ct", cs: "cz", cy: "gb-wls",
  da: "dk", de: "de", el: "gr", en: "gb", eo: "eu", es: "es", et: "ee", eu: "es-pv", fa: "ir", fi: "fi",
  fil: "ph", fr: "fr", ga: "ie", gd: "gb-sct", gl: "es-ga", gu: "in", he: "il", hi: "in", hr: "hr", hu: "hu",
  hy: "am", id: "id", is: "is", it: "it", ja: "jp", ka: "ge", kk: "kz", km: "kh", kn: "in", ko: "kr",
  ky: "kg", lb: "lu", lo: "la", lt: "lt", lv: "lv", mi: "nz", mk: "mk", ml: "in", mn: "mn", mr: "in",
  ms: "my", mt: "mt", my: "mm", nb: "no", ne: "np", nl: "nl", nn: "no", no: "no", pa: "in", pl: "pl",
  ps: "af", pt: "pt", ro: "ro", ru: "ru", se: "no", si: "lk", sk: "sk", sl: "si", so: "so", sq: "al",
  sr: "rs", sv: "se", sw: "tz", ta: "in", te: "in", tg: "tj", th: "th", tk: "tm", tl: "ph", tr: "tr",
  uk: "ua", ur: "pk", uz: "uz", vi: "vn", xh: "za", yo: "ng", zh: "cn", zu: "za",
};

/** The flag code for a locale: its region if it has one ("en-US" → us), else its language's country. */
export function flagCode(locale: string): string | undefined {
  const parts = locale.replaceAll("_", "-").toLowerCase().split("-");
  const region = parts.slice(1).find((p) => /^[a-z]{2}$/.test(p));
  if (region && FLAGS.has(region)) return region;
  const language = parts[0] ?? "";
  if (parts.includes("hant") && FLAGS.has("tw")) return "tw";
  const mapped = LANGUAGE_FLAG[language];
  if (mapped && FLAGS.has(mapped)) return mapped;
  return undefined;
}

export function Flag(props: { locale: string; className?: string }) {
  const { locale, className = "" } = props;
  const code = flagCode(locale);
  const url = code ? FLAGS.get(code) : undefined;
  const shape = `inline-block h-[0.75em] w-[1em] shrink-0 rounded-[2px] align-[-0.05em] ${className}`;
  if (!url) {
    // No country to show: a neutral chip keeps columns aligned.
    return <span aria-hidden className={`${shape} bg-default ring-1 ring-separator ring-inset`} />;
  }
  return (
    <img
      src={url}
      alt=""
      title={safeName(locale)}
      draggable={false}
      loading="lazy"
      className={`${shape} object-cover shadow-[0_0_0_1px_rgb(0_0_0/0.08)]`}
    />
  );
}

function safeName(locale: string): string {
  try {
    return languageName(locale);
  } catch {
    return locale;
  }
}
