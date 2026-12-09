import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Breadcrumbs, Button, Kbd, SearchField, Spinner, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import {
  buildTree,
  entryIssues,
  hasMissing,
  inScope,
  matchesQuery,
  parentOf,
  type Issues,
} from "../shared/filter.ts";
import type { Entry } from "../shared/types.ts";
import { useCatalog } from "./api.ts";
import { useViewState, type Filter } from "./state.ts";
import { Grid, type GridRow } from "./components/Grid.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { LanguageMenu } from "./components/LanguageMenu.tsx";
import { describe, getLocale, m } from "./i18n.ts";

export function App() {
  const { catalog, error, connection, lastExternalReload, save } = useCatalog();
  const [view, setView] = useViewState();
  const searchRef = useRef<HTMLInputElement>(null);
  const query = useDeferredValue(view.query);

  // Keys edited in this view stay visible even if they no longer match the
  // filter (e.g. "Missing"), so a row doesn't vanish right after you fill it in.
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  useEffect(() => setPinned(new Set()), [view.scope, view.query, view.filter]);

  const locales = useMemo(
    () => (catalog ? catalog.locales.filter((l) => l === catalog.baseLocale || !view.hidden.includes(l)) : []),
    [catalog, view.hidden],
  );

  const analysed = useMemo(() => {
    if (!catalog) return [];
    return catalog.entries.map((entry) => ({ entry, issues: entryIssues(entry, locales, catalog.baseLocale) }));
  }, [catalog, locales]);

  const tree = useMemo(
    () => buildTree(analysed.map(({ entry, issues }) => ({ key: entry.key, missing: hasMissing(issues) }))),
    [analysed],
  );

  const counts = useMemo(() => {
    const scoped = analysed.filter(({ entry }) => inScope(entry.key, view.scope) && matchesQuery(entry, query, locales));
    return {
      all: scoped.length,
      missing: scoped.filter(({ issues }) => hasMissing(issues)).length,
      warnings: scoped.filter(({ issues }) => issues.mismatch.length > 0).length,
    };
  }, [analysed, view.scope, query, locales]);

  const visible = useMemo(
    () =>
      analysed.filter(
        ({ entry, issues }) =>
          inScope(entry.key, view.scope) &&
          (pinned.has(entry.key) ||
            (matchesQuery(entry, query, locales) && passesFilter(issues, view.filter))),
      ),
    [analysed, view.scope, view.filter, query, locales, pinned],
  );

  const rows = useMemo(() => toRows(visible), [visible]);

  // A search that names a namespace exactly ("exempel.admin") can be opened as a folder.
  const namespaces = useMemo(() => {
    const paths = new Set<string>();
    const walk = (node: typeof tree) => {
      if (node.path) paths.add(node.path);
      node.children.forEach(walk);
    };
    walk(tree);
    return paths;
  }, [tree]);
  const queryNamespace = view.query.trim().replace(/\.$/, "");
  const openableNamespace = namespaces.has(queryNamespace) && queryNamespace !== view.scope ? queryNamespace : undefined;
  const openNamespace = () => openableNamespace && setView({ scope: openableNamespace, query: "" });

  const onSave = useCallback(
    async (key: string, locale: string, text: string) => {
      setPinned((current) => new Set(current).add(key));
      await save({ key, locale, text });
    },
    [save],
  );

  // "/" or Ctrl/Cmd+K focuses the search field.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, [contenteditable]");
      if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  if (!catalog) {
    return (
      <div className="grid h-full place-items-center text-muted">
        {error ? <p className="text-danger">{describe(error)}</p> : <Spinner />}
      </div>
    );
  }

  const scopeSegments = view.scope ? view.scope.split(".") : [];
  const projectName = catalog.projectPath.split(/[\\/]/).slice(-2).join("/");

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-separator px-4 py-2.5">
        <div className="mr-2 flex items-baseline gap-2">
          <span className="font-semibold tracking-tight">paraedit</span>
          <span className="font-mono text-xs text-muted" title={catalog.projectPath}>
            {projectName}
          </span>
        </div>

        <SearchField
          aria-label={m["header.search_label"]()}
          value={view.query}
          onChange={(query) => setView({ query })}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !view.query) searchRef.current?.blur();
            if (e.key === "Enter" && openableNamespace) openNamespace();
          }}
          className="w-full max-w-md min-w-60 flex-1"
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input ref={searchRef} placeholder={m["header.search_placeholder"]()} />
            <SearchField.ClearButton />
            {!view.query && (
              <Kbd className="mr-2 hidden sm:inline-flex">
                <Kbd.Content>/</Kbd.Content>
              </Kbd>
            )}
          </SearchField.Group>
        </SearchField>

        <ToggleButtonGroup
          aria-label={m["header.filter_label"]()}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[view.filter]}
          onSelectionChange={(keys) => {
            const [first] = [...keys];
            if (first) setView({ filter: first as Filter });
          }}
          size="sm"
        >
          <ToggleButton id="all">{m["header.filter_all"]({ count: counts.all })}</ToggleButton>
          <ToggleButton id="missing">{m["header.filter_missing"]({ count: counts.missing })}</ToggleButton>
          <ToggleButton id="warnings">{m["header.filter_warnings"]({ count: counts.warnings })}</ToggleButton>
        </ToggleButtonGroup>

        <div className="ml-auto flex items-center gap-1.5" aria-label={m["header.visible_locales"]()}>
          {catalog.locales.map((locale) => {
            const isBase = locale === catalog.baseLocale;
            const shown = isBase || !view.hidden.includes(locale);
            return (
              <ToggleButton
                key={locale}
                size="sm"
                isSelected={shown}
                isDisabled={isBase}
                onChange={(selected) =>
                  setView({
                    hidden: selected ? view.hidden.filter((l) => l !== locale) : [...view.hidden, locale],
                  })
                }
                className="font-mono"
              >
                {locale}
              </ToggleButton>
            );
          })}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-64 shrink-0 border-r border-separator bg-background-secondary md:block">
          <Sidebar tree={tree} scope={view.scope} onScope={(scope) => setView({ scope })} />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-3 border-b border-separator px-4 py-2">
            <Breadcrumbs onAction={(key) => setView({ scope: String(key) === "__root" ? "" : String(key) })}>
              <Breadcrumbs.Item id="__root">{m["tree.all_keys"]()}</Breadcrumbs.Item>
              {scopeSegments.map((segment, i) => {
                // The key must follow the id: react-aria refuses to change an item's id in place.
                const path = scopeSegments.slice(0, i + 1).join(".");
                return (
                  <Breadcrumbs.Item key={path} id={path}>
                    <span className="font-mono">{segment}</span>
                  </Breadcrumbs.Item>
                );
              })}
            </Breadcrumbs>
            {openableNamespace && (
              <Button size="sm" variant="ghost" onPress={openNamespace}>
                {m["toolbar.open_as_folder"]({ namespace: openableNamespace })}
                <Kbd className="ml-1">
                  <Kbd.Content>Enter</Kbd.Content>
                </Kbd>
              </Button>
            )}
            <span className="ml-auto text-xs text-muted tabular-nums">
              {m["toolbar.key_count"]({ shown: visible.length, total: catalog.entries.length })}
            </span>
          </div>

          {catalog.errors.length > 0 && (
            <div className="border-b border-separator bg-warning-soft px-4 py-2 text-sm text-warning-soft-foreground">
              {catalog.errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}

          {rows.length > 0 ? (
            <Grid
              rows={rows}
              locales={locales}
              baseLocale={catalog.baseLocale}
              scope={view.scope}
              onScope={(scope) => setView({ scope })}
              onSave={onSave}
            />
          ) : (
            <div className="grid flex-1 place-items-center p-8 text-center text-muted">
              <div>
                <p className="mb-3">{m["empty.no_match"]()}</p>
                <Button variant="secondary" size="sm" onPress={() => setView({ scope: "", query: "", filter: "all" })}>
                  {m["empty.clear"]()}
                </Button>
              </div>
            </div>
          )}
        </main>
      </div>

      <footer className="flex items-center gap-4 border-t border-separator px-4 py-1.5 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span
            className={`size-2 rounded-full ${
              connection === "live" ? "bg-success" : connection === "offline" ? "bg-danger" : "bg-warning"
            }`}
          />
          {connection === "live" ? m["footer.live"]() : connection === "offline" ? m["footer.offline"]() : m["footer.connecting"]()}
        </span>
        {lastExternalReload && <span>{m["footer.reloaded"]({ time: lastExternalReload.toLocaleTimeString(getLocale()) })}</span>}
        {error && <span className="text-danger">{describe(error)}</span>}
        <span className="ml-auto hidden lg:inline">
          <Kbd>
            <Kbd.Content>Enter</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_save"]()} ·{" "}
          <Kbd>
            <Kbd.Content>Tab</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_tab"]()} ·{" "}
          <Kbd>
            <Kbd.Content>Shift+Enter</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_newline"]()} ·{" "}
          <Kbd>
            <Kbd.Content>Esc</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_cancel"]()}
        </span>
        <span className="font-mono" title={catalog.files.join("\n")}>
          {m["footer.file_count"]({ count: catalog.files.length })}
        </span>
        <LanguageMenu />
      </footer>
    </div>
  );
}

function passesFilter(issues: Issues, filter: Filter): boolean {
  if (filter === "missing") return hasMissing(issues);
  if (filter === "warnings") return issues.mismatch.length > 0;
  return true;
}

/** Interleaves a group header whenever the parent namespace changes. */
function toRows(items: { entry: Entry; issues: Issues }[]): GridRow[] {
  const rows: GridRow[] = [];
  let currentGroup: { type: "group"; path: string; count: number } | undefined;
  for (const item of items) {
    const parent = parentOf(item.entry.key);
    if (!currentGroup || currentGroup.path !== parent) {
      currentGroup = { type: "group", path: parent, count: 0 };
      rows.push(currentGroup);
    }
    currentGroup.count++;
    rows.push({ type: "entry", ...item });
  }
  return rows;
}
