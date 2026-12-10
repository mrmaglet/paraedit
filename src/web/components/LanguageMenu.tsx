import { Button, Dropdown, Label } from "@heroui/react";
import { getLocale, languageName, locales, m, setLocale, type Locale } from "../i18n.ts";
import { Check, Globe } from "./icons.tsx";

/**
 * Picks paraglide-editor's own UI language. The choice is stored in localStorage;
 * without one, the browser's language is used, falling back to English.
 * setLocale reloads the page; the view survives because it lives in the URL.
 */
export function LanguageMenu() {
  const current = getLocale();
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" aria-label={m["language.menu_label"]()} className="h-6 gap-1 px-1.5 text-xs">
        <Globe className="size-3.5" />
        {languageName(current)}
      </Button>
      <Dropdown.Popover placement="top end">
        <Dropdown.Menu
          aria-label={m["language.menu_label"]()}
          selectionMode="single"
          selectedKeys={[current]}
          onAction={(key) => {
            if (key !== current) void setLocale(key as Locale);
          }}
        >
          {locales.map((locale) => (
            <Dropdown.Item key={locale} id={locale} textValue={languageName(locale)}>
              <Label>{languageName(locale)}</Label>
              {locale === current && <Check className="ml-auto size-3.5" />}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
