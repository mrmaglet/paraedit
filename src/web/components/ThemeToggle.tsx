import { useSyncExternalStore } from "react";
import { m } from "../i18n.ts";
import { Moon, Sun } from "./icons.tsx";

const STORAGE_KEY = "paraglide-editor.theme";
const root = document.documentElement;
const isDark = () => root.classList.contains("dark");

/** The class on <html> is the truth: the script in index.html also changes it, when the OS or another tab does. */
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(root, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/**
 * Switches between light and dark. Only a choice that differs from the OS is
 * stored, so switching back makes paraglide-editor follow the OS again.
 */
export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark);
  const label = dark ? m["theme.to_light"]() : m["theme.to_dark"]();
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="grid size-6 shrink-0 place-items-center rounded hover:bg-default hover:text-foreground"
      onClick={() => {
        const next = !dark;
        if (next === matchMedia("(prefers-color-scheme: dark)").matches) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, next ? "dark" : "light");
        root.classList.toggle("dark", next);
      }}
    >
      <Icon className="size-3.5" />
    </button>
  );
}
