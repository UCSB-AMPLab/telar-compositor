/**
 * AdminList — what the administrator pages that show rows have in common: the
 * page's width and heading, the table, the search with its filters, the links
 * between pages of a list, and a pill.
 *
 * Search, filters and pages are a GET form and links, so what is on screen has
 * an address. A search or a filter starts again from the first page. The table
 * scrolls sideways inside its own region, which takes keyboard focus, so a
 * narrow screen never scrolls the page itself.
 *
 * @version v1.6.0-beta
 */

import type { ReactNode, Ref } from "react";
import { Form, Link } from "react-router";
import { useTranslation } from "react-i18next";

export const controlClass =
  "inline-flex items-center justify-center rounded-[0.375rem] border border-border bg-surface px-3 py-1.5 font-heading text-sm font-semibold text-charcoal hover:bg-cream";
export const linkClass = "text-terracotta underline underline-offset-2 hover:text-terracotta-deep";

export function AdminPage({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-6 font-body text-sm text-charcoal">
      <header>
        <h1 className="break-words font-heading text-2xl font-semibold">{title}</h1>
        {note && <p className="mt-1.5 text-fg-muted">{note}</p>}
      </header>
      {children}
    </div>
  );
}

export function AdminSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="font-heading text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export interface Column {
  label: string;
  /** Numbers stand on the right. */
  numeric?: boolean;
  /** The label is for screen readers only. */
  hidden?: boolean;
}

export function AdminTable({ label, columns, children }: { label: string; columns: Column[]; children: ReactNode }) {
  return (
    <div role="region" tabIndex={0} aria-label={label} className="relative overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full min-w-[40rem] text-left">
        <thead className="bg-cream font-heading text-xs">
          <tr>
            {columns.map((c) => (
              <th key={c.label} scope="col" className={`px-4 py-3 font-semibold ${c.numeric ? "text-right" : ""}`}>
                {c.hidden ? <span className="sr-only">{c.label}</span> : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3 [&_th]:font-normal">{children}</tbody>
      </table>
    </div>
  );
}

export function Pill({ children, tone = "anil" }: { children: ReactNode; tone?: "anil" | "cream" }) {
  return (
    <span className={`mr-1.5 inline-block whitespace-nowrap rounded-full ${tone === "cream" ? "bg-cream-dark" : "bg-anil"} px-2.5 py-0.5 font-heading text-xs font-semibold uppercase tracking-wide`}>
      {children}
    </span>
  );
}

/** `ref` lets a page move focus here once an action has answered. */
export function Notice({ children, ref }: { children: ReactNode; ref?: Ref<HTMLParagraphElement> }) {
  return (
    <p ref={ref} role="status" tabIndex={ref ? -1 : undefined} className="rounded-lg border border-anil-deep bg-anil-pale p-3">
      {children}
    </p>
  );
}

function address(path: string, params: Record<string, string | null>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

export interface FilterChoice {
  key: string;
  label: string;
}

interface ListControlsProps {
  path: string;
  q: string;
  filter: string;
  /** The first is the one an address without a filter means. */
  filters: FilterChoice[];
  placeholder: string;
}

export function ListControls({ path, q, filter, filters, placeholder }: ListControlsProps) {
  const { t } = useTranslation("admin");
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Form method="get" action={path} role="search" className="flex min-w-0 flex-[1_1_18rem] items-center gap-2">
        <label htmlFor="admin-search">{t("lists.search")}</label>
        <input
          // A new search replaces what is typed, as going back does.
          key={q}
          id="admin-search"
          type="search"
          name="q"
          defaultValue={q}
          maxLength={200}
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-[0.375rem] border border-border-strong bg-surface px-3 py-2 text-base sm:text-sm"
        />
        {filter !== filters[0].key && <input type="hidden" name="filter" value={filter} />}
        <button type="submit" className={controlClass}>{t("lists.search_submit")}</button>
      </Form>
      <nav aria-label={t("lists.filter_nav")} className="flex flex-wrap gap-2">
        {filters.map((choice, i) => (
          <Link
            key={choice.key}
            to={address(path, { q, filter: i === 0 ? null : choice.key })}
            aria-current={choice.key === filter ? "true" : undefined}
            className={`${controlClass} ${choice.key === filter ? "!border-anil-deep !bg-anil-pale" : ""}`}
          >
            {choice.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

interface PagerProps {
  path: string;
  q: string;
  /** Null for the filter an address without one means. */
  filter: string | null;
  next: string | null;
  /** Whether this is the first page. */
  first: boolean;
}

export function Pager({ path, q, filter, next, first }: PagerProps) {
  const { t } = useTranslation("admin");
  if (first && !next) return null;
  return (
    <nav aria-label={t("lists.pages_nav")} className="flex flex-wrap gap-3">
      {!first && <Link to={address(path, { q, filter })} className={controlClass}>{t("lists.first_page")}</Link>}
      {next && <Link to={address(path, { q, filter, page: next })} className={controlClass}>{t("lists.next_page")}</Link>}
    </nav>
  );
}
