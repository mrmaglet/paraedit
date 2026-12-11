import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { flushSync } from "react-dom";
import { Breadcrumbs, Button, Kbd, SearchField, Spinner, ToggleButton, ToggleButtonGroup, Tooltip } from "@heroui/react";
import {
  buildTree,
  compileQuery,
  entryIssues,
  groupByParent,
  hasMissing,
  hasWarnings,
  inScope,
  parentOf,
  sortEntries,
  type Issues,
  type SortColumn,
  warningLocales,
} from "../shared/filter.ts";
import { checkKey, indexKeys, normalizeKey } from "../shared/create.ts";
import type { CreateRequest, Declaration, Entry, MessageDraft } from "../shared/types.ts";
import { useCatalog } from "./api.ts";
import { moveLocale, orderLocales, useStoredFlag, useViewState, withColumnFilter, withGroupFilter, type Filter, type ViewState } from "./state.ts";
import { Grid, type GridRow } from "./components/Grid.tsx";
import { PanelResizer, KEY_WIDTH_DEFAULT, SIDEBAR_WIDTH_DEFAULT } from "./components/PanelResizer.tsx";
import { KeyList } from "./components/KeyList.tsx";
import { Record, RecordHints } from "./components/Record.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { LanguageMenu } from "./components/LanguageMenu.tsx";
import { FilesDialog } from "./components/FilesDialog.tsx";
import { Flag } from "./components/Flag.tsx";
import { Pager } from "./components/Pager.tsx";
import { SettingSwitch } from "./components/SettingSwitch.tsx";
import { ThemeToggle } from "./components/ThemeToggle.tsx";
import { NewKeyDialog } from "./components/NewKeyDialog.tsx";
import { RemoveDialog, RenameDialog } from "./components/ManageKeysDialogs.tsx";
import { KeyMenuProvider } from "./components/KeyActions.tsx";
import { Folder, KeyPanelView, ListChecks, PanelLeft, Plus, Refresh, TableView } from "./components/icons.tsx";
import { CHECK_PATH } from "./CheckPage.tsx";
import { describe, getLocale, languageName, m } from "./i18n.ts";

export function App() {
  const { catalog, error, connection, lastExternalReload, reload, save, create, rename, removeKeys } = useCatalog();
  const [view, setView] = useViewState();
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const query = useDeferredValue(view.query);
  const groupQueries = useDeferredValue(view.groups);
  const groupsKey = JSON.stringify(view.groups);
  const columnQueries = useDeferredValue(view.columns);
  const columnsKey = JSON.stringify(view.columns);
  // The filter fields in each group's header row; can be hidden as they are busy to look at.
  const [groupFields, setGroupFields] = useStoredFlag("groupFilterFields", true);
  const [sidebarOpen, setSidebarOpen] = useStoredFlag("sidebar", true);
  // Chosen by the user: the keys in a panel with one of them open beside it, or in a table (which opens a
  // key on a page of its own). Nothing but the buttons for it changes this.
  const [keyPanel, setKeyPanel] = useStoredFlag("keyPanel", false);
  const [filesOpen, setFilesOpen] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);
  const [keyWidth, setKeyWidthState] = useState(() => Number(localStorage.getItem("keyPanelWidth")) || KEY_WIDTH_DEFAULT);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [sidebarWidth, setSidebarWidthState] = useState(() => Number(localStorage.getItem("sidebarWidth")) || SIDEBAR_WIDTH_DEFAULT);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const setSidebarWidth = (w: number) => {
    setSidebarWidthState(w);
    localStorage.setItem("sidebarWidth", String(w));
  };
  const setKeyWidth = (w: number) => {
    setKeyWidthState(w);
    localStorage.setItem("keyPanelWidth", String(w));
  };
  const [reloading, setReloading] = useState(false);

  // Keys edited in this view stay visible even if they no longer match the
  // filter (e.g. "Missing"), so a row doesn't vanish right after you fill it in.
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  useEffect(() => setPinned(new Set()), [view.scope, view.recursive, view.query, view.filter, groupsKey, columnsKey]);

  const ordered = useMemo(() => (catalog ? orderLocales(catalog.locales, view.order) : []), [catalog, view.order]);
  const locales = useMemo(
    () => (catalog ? ordered.filter((l) => l === catalog.baseLocale || !view.hidden.includes(l)) : []),
    [catalog, ordered, view.hidden],
  );
  const onMoveLocale = useCallback(
    (locale: string, target: string, after: boolean) => {
      const next = moveLocale(ordered, locale, target, after);
      // The catalog's own order needs no entry in the URL.
      setView({ order: next.every((l, i) => l === catalog?.locales[i]) ? [] : next });
    },
    [ordered, catalog, setView],
  );

  const analysed = useMemo(() => {
    if (!catalog) return [];
    return catalog.entries.map((entry) => ({ entry, issues: entryIssues(entry, locales, catalog.baseLocale) }));
  }, [catalog, locales]);

  const tree = useMemo(
    () =>
      buildTree(
        analysed.map(({ entry, issues }) => ({
          key: entry.key,
          missing: issues.missing,
          empty: issues.empty,
          mismatch: warningLocales(issues),
        })),
      ),
    [analysed],
  );

  const knownLocales = catalog?.locales;
  const matchesSearch = useMemo(() => {
    const search = compileQuery(query, locales, knownLocales);
    // The filter row's fields: each one searches its own column, all of them at once.
    const tests = Object.entries(columnQueries)
      .filter(([, q]) => q.trim())
      .map(([column, q]) => compileQuery(q, locales, knownLocales, column));
    return (entry: Entry) => search(entry) && tests.every((test) => test(entry));
  }, [query, columnQueries, locales, knownLocales]);
  // A group's column filters apply to its own rows (the keys directly in that
  // namespace), all of them at once.
  const passesGroups = useMemo(() => {
    const matchers = new Map(
      Object.entries(groupQueries).map(([path, columns]) => {
        const tests = Object.entries(columns)
          .filter(([, q]) => q.trim())
          .map(([column, q]) => compileQuery(q, locales, knownLocales, column));
        return [path, (entry: Entry) => tests.every((test) => test(entry))] as const;
      }),
    );
    return (entry: Entry) => matchers.get(parentOf(entry.key))?.(entry) ?? true;
  }, [groupQueries, locales, knownLocales]);

  const counts = useMemo(() => {
    const scoped = analysed.filter(
      ({ entry }) => inScope(entry.key, view.scope, view.recursive) && matchesSearch(entry) && passesGroups(entry),
    );
    return {
      all: scoped.length,
      missing: scoped.filter(({ issues }) => hasMissing(issues)).length,
      warnings: scoped.filter(({ issues }) => hasWarnings(issues)).length,
    };
  }, [analysed, view.scope, view.recursive, matchesSearch, passesGroups]);

  // The pipeline: scope → search and filter → group filters → grouping → sort → page.
  // Before the group filters, to count each group's rows for its header.
  const matched = useMemo(
    () =>
      analysed.filter(
        ({ entry, issues }) =>
          inScope(entry.key, view.scope, view.recursive) && (pinned.has(entry.key) || (matchesSearch(entry) && passesFilter(issues, view.filter))),
      ),
    [analysed, view.scope, view.recursive, view.filter, matchesSearch, pinned],
  );

  // A sort column that is hidden (or gone) falls back to key order.
  const sort =
    view.sort && (view.sort.column === "key" || locales.includes(view.sort.column.slice("locale:".length))) ? view.sort : undefined;

  const { units, shown } = useMemo(() => {
    const keep = (item: Item) => pinned.has(item.entry.key) || passesGroups(item.entry);
    if (!view.grouped) {
      const items = sortEntries(matched.filter(keep), sort);
      return { units: items.map((item): Unit => ({ item })), shown: items.length };
    }
    // Grouped, the groups have their own order and the sort orders the rows inside each.
    const groups = groupByParent(matched);
    if (view.groupSort === "desc") groups.reverse();
    const units: Unit[] = [];
    let shown = 0;
    for (const { path, items } of groups) {
      const kept = sortEntries(items.filter(keep), sort);
      const group = { path };
      shown += kept.length;
      // A group its own filter empties keeps its header, so the filter can be cleared.
      if (kept.length === 0) units.push({ group });
      for (const item of kept) units.push({ item, group });
    }
    return { units, shown };
  }, [matched, passesGroups, pinned, sort, view.grouped, view.groupSort]);

  const pageCount = view.size ? Math.max(1, Math.ceil(units.length / view.size)) : 1;
  const page = Math.min(view.page, pageCount);
  const rows = useMemo(() => toRows(view.size ? units.slice((page - 1) * view.size, page * view.size) : units), [units, view.size, page]);

  // The record: one key as a form. Its neighbours are the table's rows, across pages.
  const listed = useMemo(() => units.flatMap((unit) => (unit.item ? [unit.item] : [])), [units]);
  const listedRows = useMemo(() => toRows(units.filter((unit) => unit.item)), [units]);
  const record = useMemo(() => {
    if (!view.key) return undefined;
    const item = analysed.find(({ entry }) => entry.key === view.key);
    if (!item) return undefined;
    const index = listed.findIndex(({ entry }) => entry.key === view.key);
    return { ...item, position: index === -1 ? undefined : { index, total: listed.length } };
  }, [view.key, analysed, listed]);
  // The table comes back on the page of the record it was left at, with its row focused.
  const returnTo = useRef<string>(undefined);
  // The row last worked in, which the panel opens at if it is on the page (or else at the page's first).
  const lastRow = useRef<string>(undefined);
  // A key opened by the panel itself, or by switching to it, doesn't take the focus.
  const [unfocused, setUnfocused] = useState<string>();
  const openRecord = useCallback(
    (key: string, patch: Partial<ViewState> = {}) => {
      setUnfocused(undefined);
      setView({ ...patch, key });
    },
    [setView],
  );
  const stepRecord = (step: -1 | 1) => {
    const next = record?.position && listed[record.position.index + step];
    if (next) openRecord(next.entry.key);
  };
  // The panel always has a key open beside it when there is one: the first, until another is chosen.
  // (Not while the list is behind the search being typed.)
  const settled = query === view.query && groupQueries === view.groups && columnQueries === view.columns;
  const firstKey = keyPanel && !record && settled ? listed[0]?.entry.key : undefined;
  useLayoutEffect(() => {
    if (firstKey === undefined) return;
    setUnfocused(firstKey);
    setView({ key: firstKey }, { replace: true });
  }, [firstKey, setView]);
  /**
   * Changes which keys are shown, where they are shown: an open record gives way to
   * the table, while the panel only changes its list (and its key, unless that is kept).
   */
  const browse = (patch: Partial<ViewState>, keepKey = true) => {
    returnTo.current = undefined;
    setView({ ...patch, ...(keyPanel && keepKey ? {} : { key: "" }) });
  };
  const openFolder = (scope: string, patch: Partial<ViewState> = {}) =>
    browse({ scope, ...patch }, !!record?.position && inScope(record.entry.key, scope, view.recursive));
  const showTable = () => {
    const key = view.key;
    returnTo.current = key || returnTo.current;
    const at = key ? units.findIndex((unit) => unit.item?.entry.key === key) : -1;
    setKeyPanel(false);
    // The choice of table or panel is not in the history, so switching is no step in it.
    setView({ key: "", ...(view.size && at !== -1 ? { page: Math.floor(at / view.size) + 1 } : {}) }, { replace: keyPanel });
  };
  const showPanel = () => {
    setKeyPanel(true);
    if (record) return;
    const keys = rows.flatMap((row) => (row.type === "entry" ? [row.entry.key] : []));
    const key = keys.find((k) => k === lastRow.current) ?? keys[0] ?? "";
    setUnfocused(key);
    setView({ key }, { replace: true });
  };

  const setGroupFilter = useCallback(
    (path: string, column: string, value: string) => setView({ groups: withGroupFilter(view.groups, path, column, value) }),
    [view.groups, setView],
  );
  const setColumnFilter = useCallback(
    (column: string, value: string) => setView({ columns: withColumnFilter(view.columns, column, value) }),
    [view.columns, setView],
  );
  const groupFilters = Object.entries(view.groups).flatMap(([path, columns]) =>
    Object.entries(columns).map(([column, value]) => ({ path, column, value })),
  );

  const onSort = (column: SortColumn) => {
    const current = sort ?? { column: "key", dir: "asc" };
    if (current.column !== column) return setView({ sort: { column, dir: "asc" } });
    if (current.dir === "asc") return setView({ sort: { column, dir: "desc" } });
    setView({ sort: undefined }); // third click: back to key order
  };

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
  const openNamespace = () => openableNamespace && openFolder(openableNamespace, { query: "" });

  const onSave = useCallback(
    async (key: string, locale: string, text: string) => {
      setPinned((current) => new Set(current).add(key));
      await save({ key, locale, text });
    },
    [save],
  );
  /** Saves whole messages (with variants) of a key, in one or more languages, and optionally its variables. */
  const onSaveMessages = useCallback(
    async (key: string, messages: Record<string, MessageDraft>, declarations?: Declaration[]) => {
      setPinned((current) => new Set(current).add(key));
      return save({ key, messages, ...(declarations ? { declarations } : {}) });
    },
    [save],
  );

  // Adding keys: what the new key starts with ("exempel.shop."); undefined while the dialog is closed.
  const [adding, setAdding] = useState<string>();
  const addIn = useCallback((path: string) => setAdding(path ? `${path}.` : ""), []);
  /** The folder being worked in: the open record's, or the one shown. */
  const here = view.key ? parentOf(view.key) : view.scope;
  const onCreate = useCallback(
    async (request: CreateRequest) => {
      const entries = await create(request);
      setPinned((current) => new Set([...current, ...entries.map((e) => e.key)]));
      return entries;
    },
    [create],
  );
  // A created key is shown where it landed: its row, or its record when one was open.
  const [reveal, setReveal] = useState<string>();
  const onRevealed = useCallback(() => setReveal(undefined), []);
  const onCreated = (keys: string[]) => {
    setAdding(undefined);
    const first = keys[0];
    if (!first) return;
    const elsewhere = !keys.every((key) => inScope(key, view.scope, view.recursive));
    const patch: Partial<ViewState> = elsewhere ? { scope: parentOf(first), query: "", filter: "all", groups: {}, columns: {} } : {};
    if (keyPanel || view.key) return openRecord(first, patch);
    if (elsewhere) setView(patch);
    // Once the dialog is gone and has let go of the focus.
    setTimeout(() => setReveal(first), 350);
  };
  useEffect(() => {
    if (!reveal || !view.size) return;
    const at = units.findIndex((unit) => unit.item?.entry.key === reveal);
    const target = Math.floor(at / view.size) + 1;
    if (at !== -1 && target !== page) setView({ page: target });
  }, [reveal, units, view.size, page, setView]);

  // Renaming and deleting: the key or folder the dialog is about.
  const [renaming, setRenaming] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const allKeys = useMemo(() => catalog?.entries.map((e) => e.key) ?? [], [catalog?.entries]);
  /** A path after `from` became `to`: itself, or something below it. */
  const moved = (at: string, from: string, to: string) => (at === from || at.startsWith(`${from}.`) ? to + at.slice(from.length) : at);
  const onRenameKeys = async (renames: { from: string; to: string }[], to: string) => {
    const from = renaming ?? "";
    await rename({ renames });
    setPinned((current) => new Set([...current, ...renames.map((r) => r.to)]));
    setRenaming(undefined);
    // What was open or shown follows its new name.
    const key = view.key && renames.find((r) => r.from === view.key)?.to;
    const scope = moved(view.scope, from, to);
    if (key) openRecord(key, { scope });
    else if (scope !== view.scope) setView({ scope });
  };
  const onRemoveKeys = async (keys: string[]) => {
    const path = removing ?? "";
    await removeKeys({ keys });
    setRemoving(undefined);
    const gone = new Set(keys);
    // The table or panel carries on without them; a folder shown that no longer exists gives way to its parent.
    const patch: Partial<ViewState> = {};
    if (view.key && gone.has(view.key)) patch.key = "";
    if (view.scope === path || view.scope.startsWith(`${path}.`)) patch.scope = parentOf(path);
    if (Object.keys(patch).length) setView(patch);
  };

  const sidebarRef = useRef<HTMLElement>(null);
  const showSidebarRef = useRef<HTMLButtonElement>(null);
  const hideSidebarRef = useRef<HTMLButtonElement>(null);
  /** The button is in the panel while it is open, else in the toolbar. Focus that would be lost moves to the other one. */
  const toggleSidebar = () => {
    const focused = document.activeElement;
    const move = sidebarOpen ? sidebarRef.current?.contains(focused) : focused !== null && focused === showSidebarRef.current;
    flushSync(() => setSidebarOpen(!sidebarOpen));
    // Without scrolling: the panel is still sliding in.
    if (move) (sidebarOpen ? showSidebarRef : hideSidebarRef).current?.focus({ preventScroll: true });
  };

  // Ctrl/Cmd+B shows or hides the navigation panel. Caught on the way down: the search fields keep their key presses.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== "b" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("[role=dialog], [role=alertdialog], [role=menu]")) return;
      e.preventDefault();
      // Narrow windows have no panel to toggle.
      if (!e.repeat && sidebarRef.current?.getClientRects().length) toggleSidebar();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [sidebarOpen]);

  // "/" or Ctrl/Cmd+K focuses the search field, N adds a key (next to the one focused in the table).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, select, [contenteditable]");
      if (target.closest("[role=dialog], [role=alertdialog], [role=menu]")) return;
      if (e.key.toLowerCase() === "n" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const focused = target.closest<HTMLElement>("[data-key]")?.dataset["key"];
        addIn(focused !== undefined ? parentOf(focused) : here);
        return;
      }
      if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [addIn, here]);

  if (!catalog) {
    return (
      <div className="grid h-full place-items-center text-muted">
        {error ? <p className="text-danger">{describe(error)}</p> : <Spinner />}
      </div>
    );
  }

  // An empty table because the keys are all in subfolders, which are left out.
  const onlyInSubfolders =
    rows.length === 0 &&
    !view.recursive &&
    analysed.some(
      ({ entry, issues }) =>
        inScope(entry.key, view.scope) && matchesSearch(entry) && passesFilter(issues, view.filter) && passesGroups(entry),
    );

  // A search for a key that doesn't exist is a good start for creating it.
  const searchedKey = normalizeKey(view.query.trim());
  const creatable = /^[^\s":!]+$/.test(view.query.trim()) && !checkKey(searchedKey, indexKeys(catalog.entries.map((e) => e.key))).error ? searchedKey : undefined;

  const scopeSegments = view.scope ? view.scope.split(".") : [];
  const projectName = catalog.projectPath.split(/[\\/]/).slice(-2).join("/");

  // No keys to show, in either view.
  const emptyState = onlyInSubfolders ? (
    <div className="grid flex-1 place-items-center p-8 text-center text-muted">
      <div>
        <p className="mb-3">{m["empty.only_in_subfolders"]()}</p>
        <Button variant="secondary" size="sm" onPress={() => setView({ recursive: true })}>
          <span className="btn-label">{m["tree.include_subfolders"]()}</span>
        </Button>
      </div>
    </div>
  ) : (
    <div className="grid flex-1 place-items-center p-8 text-center text-muted">
      <div>
        <p className="mb-3">{catalog.entries.length ? m["empty.no_match"]() : m["create.no_keys"]()}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {catalog.entries.length > 0 && (
            <Button variant="secondary" size="sm" onPress={() => setView({ scope: "", query: "", filter: "all", groups: {}, columns: {} })}>
              <span className="btn-label">{m["empty.clear"]()}</span>
            </Button>
          )}
          {(creatable || catalog.entries.length === 0) && (
            <Button size="sm" onPress={() => setAdding(creatable ?? "")}>
              <Plus className="size-3.5" />
              <span className="btn-label">{creatable ? m["create.create_named"]({ key: creatable }) : m["create.add"]()}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    // One context menu for keys and folders, wherever they are listed.
    <KeyMenuProvider onAdd={addIn} onRename={setRenaming} onRemove={setRemoving}>
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-separator px-4 py-2.5">
        <div className="mr-2 flex items-baseline gap-2">
          <span className="font-semibold tracking-tight">paraglide-editor</span>
          <span className="font-mono text-xs text-muted" title={catalog.projectPath}>
            {projectName}
          </span>
        </div>

        <SearchField
          aria-label={m["header.search_label"]()}
          value={view.query}
          onChange={(query) => browse({ query })}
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
        <SyntaxHelp />

        <ToggleButtonGroup
          aria-label={m["header.filter_label"]()}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[view.filter]}
          onSelectionChange={(keys) => {
            const [first] = [...keys];
            if (first) browse({ filter: first as Filter }, !!record && passesFilter(record.issues, first as Filter));
          }}
          size="sm"
        >
          <ToggleButton id="all"><span className="btn-label">{m["header.filter_all"]({ count: counts.all })}</span></ToggleButton>
          <ToggleButton id="missing"><span className="btn-label">{m["header.filter_missing"]({ count: counts.missing })}</span></ToggleButton>
          <ToggleButton id="warnings"><span className="btn-label">{m["header.filter_warnings"]({ count: counts.warnings })}</span></ToggleButton>
        </ToggleButtonGroup>

        <div className="ml-auto flex items-center gap-1.5" aria-label={m["header.visible_locales"]()}>
          <a href={CHECK_PATH} className="button button--ghost button--sm" title={m["check.open_hint"]()}>
            <ListChecks className="size-3.5" />
            <span className="btn-label">{m["check.open"]()}</span>
          </a>
          <Button size="sm" variant="ghost" onPress={() => setFilesOpen(true)} className="mr-1">
            <Folder className="size-3.5" />
            <span className="btn-label">{m["header.files"]()}</span>
          </Button>
          {catalog.locales.length > 1 &&
            (() => {
              // Each shortcut lights up only when the language toggles match it; a custom mix lights neither.
              const others = catalog.locales.filter((l) => l !== catalog.baseLocale);
              const allShown = others.every((l) => !view.hidden.includes(l));
              const noneShown = others.every((l) => view.hidden.includes(l));
              const shortcut = (active: boolean) =>
                `h-7 min-w-0 px-2 text-xs ${active ? "bg-default font-medium text-foreground" : "text-muted"}`;
              return (
                <div className="flex items-center text-xs" role="group" aria-label={m["header.visible_locales"]()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={shortcut(allShown)}
                    aria-pressed={allShown}
                    aria-label={m["header.show_all_hint"]()}
                    onPress={() => setView({ hidden: [] })}
                  >
                    <span className="btn-label">{m["header.show_all_locales"]()}</span>
                  </Button>
                  <span className="text-muted" aria-hidden>
                    /
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={shortcut(noneShown)}
                    aria-pressed={noneShown}
                    aria-label={m["header.hide_all_hint"]()}
                    onPress={() => setView({ hidden: others })}
                  >
                    <span className="btn-label">{m["header.hide_all_locales"]()}</span>
                  </Button>
                </div>
              );
            })()}
          {/* The base language first, whatever the column order. */}
          {[catalog.baseLocale, ...ordered.filter((l) => l !== catalog.baseLocale)].map((locale) => {
            const isBase = locale === catalog.baseLocale;
            const shown = isBase || !view.hidden.includes(locale);
            const toggle = (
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
                className="group gap-1.5 font-mono"
              >
                {/* The flag dims with the label: for the base language and for hidden ones. */}
                <Flag locale={locale} className={isBase || !shown ? "opacity-50" : undefined} />
                <span className="btn-label">{locale}</span>
              </ToggleButton>
            );
            if (!isBase) return toggle;
            return (
              <Tooltip key={locale} delay={600} closeDelay={0}>
                <Tooltip.Trigger className="inline-flex cursor-default" aria-label={m["header.base_locked"]({ language: languageName(locale) })}>
                  {toggle}
                </Tooltip.Trigger>
                <Tooltip.Content placement="bottom" className="max-w-64">
                  {m["header.base_locked"]({ language: languageName(locale) })}
                </Tooltip.Content>
              </Tooltip>
            );
          })}
        </div>
      </header>

      <div ref={bodyRef} className="flex min-h-0 flex-1">
        {/* Stays mounted when hidden, so its open folders and filter are kept. The content has a fixed
            width and is aligned right: it slides out to the left instead of being squeezed. */}
        <aside
          id="sidebar"
          ref={sidebarRef}
          inert={!sidebarOpen}
          className={`hidden shrink-0 justify-end overflow-clip md:flex ${resizingSidebar ? "" : "transition-[width] duration-200 ease-out motion-reduce:transition-none"}`}
          style={{ width: sidebarOpen ? sidebarWidth : 0 }}
        >
          <div style={{ width: sidebarWidth }} className="shrink-0 border-r border-separator bg-background-secondary">
            <Sidebar
              tree={tree}
              scope={view.scope}
              locales={locales}
              onScope={openFolder}
              recursive={view.recursive}
              onRecursive={(recursive) => browse({ recursive })}
              onAdd={addIn}
              onHide={toggleSidebar}
              hideRef={hideSidebarRef}
            />
          </div>
        </aside>
        {sidebarOpen && (
          <PanelResizer
            width={sidebarWidth}
            onChange={setSidebarWidth}
            container={bodyRef}
            defaultWidth={SIDEBAR_WIDTH_DEFAULT}
            maxShare={0.4}
            show="md:block"
            label={m["tree.resize"]()}
            onDragging={setResizingSidebar}
          />
        )}

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-separator px-4 py-2">
            {!sidebarOpen && (
              <button
                ref={showSidebarRef}
                type="button"
                aria-expanded={false}
                aria-controls="sidebar"
                aria-keyshortcuts="Control+B Meta+B"
                aria-label={m["tree.show_panel"]()}
                title={`${m["tree.show_panel"]()} (Ctrl+B)`}
                className="-mx-1 hidden size-7 shrink-0 place-items-center rounded text-muted hover:bg-default hover:text-foreground md:grid"
                onClick={toggleSidebar}
              >
                <PanelLeft className="size-4" />
              </button>
            )}
            <ToggleButtonGroup
              aria-label={m["toolbar.view_label"]()}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[keyPanel ? "panel" : "table"]}
              size="sm"
            >
              {/* Pressed while it is the choice, it goes from an open key back to the table. */}
              <ToggleButton id="table" className="h-7 gap-1.5 text-xs" onPress={showTable}>
                <TableView className="size-3.5" />
                <span className="btn-label">{m["toolbar.view_table"]()}</span>
              </ToggleButton>
              <ToggleButton id="panel" className="h-7 gap-1.5 text-xs" onPress={showPanel}>
                <KeyPanelView className="size-3.5" />
                <span className="btn-label">{m["toolbar.view_panel"]()}</span>
              </ToggleButton>
            </ToggleButtonGroup>
            <Breadcrumbs onAction={(key) => openFolder(String(key) === "__root" ? "" : String(key))}>
              <Breadcrumbs.Item id="__root">{m["tree.all_keys"]()}</Breadcrumbs.Item>
              {scopeSegments.map((segment, i) => {
                // The key must follow the id: react-aria refuses to change an item's id in place.
                const path = scopeSegments.slice(0, i + 1).join(".");
                return (
                  <Breadcrumbs.Item key={path} id={path}>
                    <span className="font-mono leading-none">{segment}</span>
                  </Breadcrumbs.Item>
                );
              })}
            </Breadcrumbs>
            {openableNamespace && (
              <Button size="sm" variant="ghost" onPress={openNamespace}>
                <span className="btn-label">{m["toolbar.open_as_folder"]({ namespace: openableNamespace })}</span>
                <Kbd className="ml-1">
                  <Kbd.Content>Enter</Kbd.Content>
                </Kbd>
              </Button>
            )}
            {groupFilters.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={m["toolbar.group_filters"]()}>
                {groupFilters.map(({ path, column, value }) => (
                  <span
                    key={`${path}:${column}`}
                    className="inline-flex items-center gap-1 rounded-full border border-separator bg-surface-secondary py-0.5 pr-1 pl-2.5 text-xs"
                  >
                    <span className="text-muted">{m["toolbar.group_filter_in"]()}</span>
                    <span className="font-mono">{path || m["grid.root_level"]()}</span>
                    <span className="text-muted">·</span>
                    <span className="flex items-center gap-1">
                      {column === "key" ? m["grid.key_column"]() : <Flag locale={column} />}
                      {column !== "key" && <span className="font-mono">{column}</span>}:
                    </span>
                    <span className="max-w-40 truncate font-mono font-medium">{value}</span>
                    <button
                      type="button"
                      className="rounded-full px-1 text-muted hover:bg-default hover:text-foreground"
                      aria-label={m["toolbar.remove_group_filter"]({ path: path || m["grid.root_level"]() })}
                      title={m["toolbar.remove_group_filter"]({ path: path || m["grid.root_level"]() })}
                      onClick={() => browse({ groups: withGroupFilter(view.groups, path, column, "") })}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {groupFilters.length > 1 && (
                  <Button size="sm" variant="ghost" className="h-6 min-w-0 px-2 text-xs" onPress={() => browse({ groups: {} })}>
                    <span className="btn-label">{m["toolbar.clear_group_filters"]()}</span>
                  </Button>
                )}
              </div>
            )}
            <Button size="sm" className="ml-auto h-7 text-xs" onPress={() => addIn(here)} aria-keyshortcuts="n">
              <Plus className="size-3.5" />
              <span className="btn-label">{m["create.add"]()}</span>
            </Button>
            <ToggleButton
              size="sm"
              className="h-7 text-xs"
              isSelected={view.grouped}
              onChange={(grouped) => browse({ grouped })}
            >
              <span className="btn-label">{m["toolbar.group_by_folder"]()}</span>
            </ToggleButton>
            <span className="text-xs text-muted tabular-nums">
              {m["toolbar.key_count"]({ shown, total: catalog.entries.length })}
            </span>
          </div>

          {catalog.errors.length > 0 && (
            <div className="border-b border-separator bg-warning-soft px-4 py-2 text-sm text-warning-soft-foreground">
              {catalog.errors.map((e, i) => (
                <p key={i}>{e}</p>
              ))}
            </div>
          )}

          {keyPanel || record ? (
            <div className="@container flex min-h-0 flex-1 flex-col">
              <div ref={splitRef} className="flex min-h-0 flex-1 flex-col @3xl:flex-row" style={{ "--key-w": `${keyWidth}px` } as CSSProperties}>
                {keyPanel && (
                  <KeyList
                    ref={panelRef}
                    rows={listedRows}
                    current={record?.entry.key}
                    position={record?.position}
                    onOpen={openRecord}
                    onStep={stepRecord}
                    filter={view.columns["key"] ?? ""}
                    onFilter={(value) => setColumnFilter("key", value)}
                    onAdd={addIn}
                    grouped={view.grouped}
                    sort={sort}
                    // Key order is what the table has without a sort.
                    onSort={(dir) => setView({ sort: dir === "asc" ? undefined : { column: "key", dir } })}
                    groupSort={view.groupSort}
                    onGroupSort={(groupSort) => setView({ groupSort })}
                  />
                )}
                {keyPanel && record && <PanelResizer width={keyWidth} onChange={setKeyWidth} container={splitRef} defaultWidth={KEY_WIDTH_DEFAULT} maxShare={0.6} show="@3xl:block" label={m["record.resize"]()} />}
                {record ? (
                  <Record
                    entry={record.entry}
                    revision={catalog.revision}
                    besidePanel={keyPanel}
                    autoFocus={record.entry.key !== unfocused}
                    issues={record.issues}
                    locales={locales}
                    order={view.recordOrder}
                    // Dragging a field makes the order the record's own again.
                    onOrder={(recordOrder) => setView({ recordOrder, recordSort: "custom" })}
                    sort={view.recordSort}
                    onSort={(recordSort) => setView({ recordSort })}
                    baseFirst={view.recordBaseFirst}
                    onBaseFirst={(recordBaseFirst) => setView({ recordBaseFirst })}
                    hiddenLocales={ordered.filter((l) => !locales.includes(l))}
                    allLocales={catalog.locales}
                    baseLocale={catalog.baseLocale}
                    position={record.position}
                    onSaveMessages={onSaveMessages}
                    onClose={keyPanel ? () => panelRef.current?.querySelector<HTMLElement>("[aria-current]")?.focus() : showTable}
                    onStep={stepRecord}
                    onScope={openFolder}
                    onShowLocale={(locale) => setView({ hidden: view.hidden.filter((l) => l !== locale) })}
                    onRename={() => setRenaming(record.entry.key)}
                  />
                ) : (
                  listed.length === 0 && emptyState
                )}
              </div>
            </div>
          ) : rows.length > 0 ? (
            <div
              className="contents"
              onFocusCapture={(e) => {
                const key = e.target.closest<HTMLElement>("[data-key]")?.dataset["key"];
                if (key) lastRow.current = key;
              }}
            >
              <Grid
                key={page}
                rows={rows}
                locales={locales}
                baseLocale={catalog.baseLocale}
                scope={view.scope}
                onScope={(scope) => setView({ scope })}
                onSave={onSave}
                onSaveMessages={onSaveMessages}
                sort={sort}
                onSort={onSort}
                groupSort={view.groupSort}
                onGroupSort={() => setView({ groupSort: view.groupSort === "asc" ? "desc" : "asc" })}
                groupFilters={view.groups}
                onGroupFilter={setGroupFilter}
                groupFilterFields={groupFields}
                columnFilters={view.columns}
                onColumnFilter={setColumnFilter}
                onMoveLocale={onMoveLocale}
                onOpen={openRecord}
                initialKey={returnTo.current}
                onAdd={addIn}
                revealKey={reveal}
                onRevealed={onRevealed}
              />
            </div>
          ) : (
            emptyState
          )}

          {!keyPanel && !record && units.length > 0 && (
            <Pager
              total={units.length}
              size={view.size}
              page={page}
              pageCount={pageCount}
              onSize={(size) => setView({ size })}
              onPage={(next) => setView({ page: next })}
            >
              {view.grouped && (
                <SettingSwitch
                  label={m["pages.show_group_fields"]()}
                  hint={m["pages.group_fields_hint"]()}
                  isSelected={groupFields}
                  onChange={setGroupFields}
                />
              )}
            </Pager>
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
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1 hover:bg-default hover:text-foreground"
          title={m["footer.reload_hint"]()}
          aria-disabled={reloading}
          onClick={() => {
            if (reloading) return;
            setReloading(true);
            void reload().finally(() => setReloading(false));
          }}
        >
          <Refresh className={`size-3 ${reloading ? "animate-spin motion-reduce:animate-none" : ""}`} />
          {m["footer.reload"]()}
        </button>
        {lastExternalReload && <span>{m["footer.reloaded"]({ time: lastExternalReload.toLocaleTimeString(getLocale()) })}</span>}
        {error && <span className="text-danger">{describe(error)}</span>}
        <span className="ml-auto hidden lg:inline">
          {keyPanel || record ? (
            <RecordHints besidePanel={keyPanel} />
          ) : (
            <>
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
          {m["footer.hint_cancel"]()} ·{" "}
          <Kbd>
            <Kbd.Content>F</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_filter_group"]()} ·{" "}
          <Kbd>
            <Kbd.Content>Alt+Enter</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_open_record"]()} ·{" "}
          <Kbd>
            <Kbd.Content>N</Kbd.Content>
          </Kbd>{" "}
          {m["footer.hint_new_key"]()}
            </>
          )}
        </span>
        <button
          type="button"
          className="rounded px-1 font-mono hover:bg-default hover:text-foreground"
          title={catalog.files.join("\n")}
          onClick={() => setFilesOpen(true)}
        >
          {m["footer.file_count"]({ count: catalog.files.length })}
        </button>
        <ThemeToggle />
        <LanguageMenu />
      </footer>
      <NewKeyDialog
        initial={adding}
        onClose={() => setAdding(undefined)}
        catalog={catalog}
        locales={locales}
        onCreate={onCreate}
        onDone={onCreated}
        onOpenKey={(key) => {
          setAdding(undefined);
          openRecord(key);
        }}
      />
      <RenameDialog path={renaming} keys={allKeys} onClose={() => setRenaming(undefined)} onRename={onRenameKeys} />
      <RemoveDialog path={removing} keys={allKeys} onClose={() => setRemoving(undefined)} onRemove={onRemoveKeys} />
      <FilesDialog isOpen={filesOpen} onOpenChange={setFilesOpen} />
    </div>
    </KeyMenuProvider>
  );
}

function passesFilter(issues: Issues, filter: Filter): boolean {
  if (filter === "missing") return hasMissing(issues);
  if (filter === "warnings") return hasWarnings(issues);
  return true;
}

type Item = { entry: Entry; issues: Issues };
type GroupInfo = { path: string };
/** A row of the table before headers are added: a key, or the header of a group with no rows left. */
type Unit = { item: Item; group?: GroupInfo } | { item?: undefined; group: GroupInfo };

/** Puts a group header before each group's first row on the page. */
function toRows(units: Unit[]): GridRow[] {
  const rows: GridRow[] = [];
  let current: GroupInfo | undefined;
  for (const { item, group } of units) {
    if (group && group !== current) {
      current = group;
      rows.push({ type: "group", ...group });
    }
    if (item) rows.push({ type: "entry", ...item });
  }
  return rows;
}

const SYNTAX: [string, () => string][] = [
  ["settings.account", () => m["syntax_help.path"]()],
  ["sv:text", () => m["syntax_help.locale"]()],
  ["sv:!", () => m["syntax_help.gap_locale"]()],
  ["!", () => m["syntax_help.gap"]()],
  ["key:text", () => m["syntax_help.key"]()],
  ["-word", () => m["syntax_help.not"]()],
  ['"two words"', () => m["syntax_help.phrase"]()],
];

/** Explains the query syntax, shared by the search field and the group filters. */
function SyntaxHelp() {
  return (
    <Tooltip delay={200} closeDelay={0}>
      <Tooltip.Trigger
        className="-ml-1.5 inline-flex size-6 cursor-help items-center justify-center rounded-full border border-separator text-xs text-muted hover:text-foreground"
        aria-label={m["syntax_help.title"]()}
      >
        ?
      </Tooltip.Trigger>
      <Tooltip.Content placement="bottom" className="max-w-sm">
        <p className="mb-1.5 font-medium">{m["syntax_help.title"]()}</p>
        <table className="text-xs">
          <tbody>
            {SYNTAX.map(([example, text]) => (
              <tr key={example}>
                <td className="pr-3 align-top font-mono whitespace-nowrap">{example}</td>
                <td className="pb-0.5">{text()}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1.5 text-xs opacity-80">{m["syntax_help.groups"]()}</p>
      </Tooltip.Content>
    </Tooltip>
  );
}
