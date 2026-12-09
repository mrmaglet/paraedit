import type { ReactNode } from "react";
import { Pagination, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { PAGE_SIZES } from "../state.ts";
import { getLocale, m } from "../i18n.ts";

/** Rows-per-page choice (all by default) and page links. */
export function Pager(props: {
  total: number;
  /** 0 means all rows. */
  size: number;
  page: number;
  pageCount: number;
  onSize: (size: number) => void;
  onPage: (page: number) => void;
  /** Small controls at the bar's far end. */
  children?: ReactNode;
}) {
  const { total, size, page, pageCount, onSize, onPage, children } = props;
  const number = (n: number) => n.toLocaleString(getLocale());
  const from = size ? (page - 1) * size + 1 : 1;
  const to = size ? Math.min(total, page * size) : total;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-separator px-4 py-1.5 text-xs text-muted">
      <div className="flex items-center gap-2">
        <span id="page-size-label">{m["pages.size_label"]()}</span>
        <ToggleButtonGroup
          aria-labelledby="page-size-label"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[String(size)]}
          onSelectionChange={(keys) => {
            const [first] = [...keys];
            if (first !== undefined) onSize(Number(first));
          }}
          size="sm"
        >
          {PAGE_SIZES.map((n) => (
            <ToggleButton key={n} id={String(n)} className="h-6 px-2 text-xs tabular-nums">
              {n === 0 ? m["pages.all"]() : number(n)}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>

      <span className="tabular-nums">{m["pages.range"]({ from: number(from), to: number(to), total: number(total) })}</span>

      <div className="ml-auto flex items-center gap-4">
      {pageCount > 1 && (
        <Pagination size="sm" className="w-auto">
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous isDisabled={page <= 1} onPress={() => onPage(page - 1)} aria-label={m["pages.previous"]()}>
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            {pageList(page, pageCount).map((p, i) =>
              p === undefined ? (
                <Pagination.Item key={`gap${i}`}>
                  <Pagination.Ellipsis />
                </Pagination.Item>
              ) : (
                <Pagination.Item key={p}>
                  <Pagination.Link isActive={p === page} onPress={() => onPage(p)} aria-label={m["pages.page"]({ page: p })}>
                    {p}
                  </Pagination.Link>
                </Pagination.Item>
              ),
            )}
            <Pagination.Item>
              <Pagination.Next isDisabled={page >= pageCount} onPress={() => onPage(page + 1)} aria-label={m["pages.next"]()}>
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
      {children}
      </div>
    </div>
  );
}

/** 1 … 4 5 6 … 20; undefined marks a gap. */
export function pageList(page: number, count: number): (number | undefined)[] {
  const pages = new Set([1, count, page - 1, page, page + 1].filter((p) => p >= 1 && p <= count));
  if (page <= 3) [2, 3, 4].forEach((p) => p <= count && pages.add(p));
  if (page >= count - 2) [count - 1, count - 2, count - 3].forEach((p) => p >= 1 && pages.add(p));
  const sorted = [...pages].sort((a, b) => a - b);
  const result: (number | undefined)[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1]! > 1) result.push(undefined);
    result.push(p);
  });
  return result;
}
