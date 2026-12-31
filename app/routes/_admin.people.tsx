/**
 * This file is the list of people in the administrator area: search, filters,
 * and 50 accounts to a page, newest activity first.
 *
 * @version v1.6.0-beta
 */

import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.people";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { getLocale } from "~/i18n/i18next.server";
import { PEOPLE_FILTERS, isFirstPage, listPeople } from "~/lib/admin-lists.server";
import { dateLabel, dayLabel } from "~/lib/admin-dates";
import { AdminPage, AdminTable, ListControls, Notice, Pager, Pill, controlClass } from "~/components/features/admin/AdminList";
import { DownloadLink } from "~/components/features/admin/DownloadLink";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 200);
  const filter = PEOPLE_FILTERS.find((f) => f === params.get("filter")) ?? "everyone";
  const page = params.get("page");
  const now = new Date();
  const locale = await getLocale(request);
  const { total, rows, next } = await listPeople(getDb((context.cloudflare.env as Env).DB), { q, filter, page, now });
  return {
    q,
    filter,
    total,
    next,
    first: isFirstPage(page),
    gone: params.get("gone") === "1",
    rows: rows.map((r) => ({ ...r, joined: dateLabel(r.joined, locale), lastEdited: dayLabel(r.lastEdited, locale, now) })),
  };
}

export default function AdminPeople({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation("admin");
  const { q, filter, total, next, first, gone, rows } = loaderData;
  const narrowed = q !== "" || filter !== "everyone";
  return (
    <AdminPage title={t("people.heading")} note={t(narrowed ? "people.matches" : "people.accounts", { count: total })}>
      {gone && <Notice>{t("people.gone")}</Notice>}
      <ListControls
        path="/admin/people"
        q={q}
        filter={filter}
        placeholder={t("people.search_placeholder")}
        filters={[
          { key: "everyone", label: t("people.filter_everyone") },
          { key: "instructors", label: t("people.filter_instructors") },
          { key: "administrators", label: t("people.filter_administrators") },
          { key: "active", label: t("people.filter_active") },
          { key: "suspended", label: t("people.filter_suspended") },
        ]}
      />
      {rows.length === 0 ? (
        <p>{t("people.none")}</p>
      ) : (
        <AdminTable
          label={t("people.heading")}
          columns={[
            { label: t("people.col_person") },
            { label: t("people.col_access") },
            { label: t("people.col_sites"), numeric: true },
            { label: t("people.col_joined") },
            { label: t("lists.last_edited") },
            { label: t("lists.open"), hidden: true },
          ]}
        >
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                {r.name && <span className="block">{r.name}</span>}
                <span className={r.name ? "text-fg-muted" : ""}>{r.login}</span>
                {r.suspended && <span className="ml-2"><Pill tone="cream">{t("access.suspended")}</Pill></span>}
              </th>
              <td>
                {r.role && <Pill>{t(r.role === "superadmin" ? "access.superadmin" : "access.administrator")}</Pill>}
                {r.instructor && <Pill>{t("access.instructor")}</Pill>}
                {!r.role && !r.instructor && t("access.author")}
              </td>
              <td className="text-right tabular-nums">{r.sites}</td>
              <td>{r.joined ?? t("lists.not_recorded")}</td>
              <td>{r.lastEdited ?? t("lists.never")}</td>
              <td>
                <Link to={`/admin/people/${r.id}`} className={controlClass}>
                  {t("lists.open")} <span className="sr-only">{r.name ?? r.login}</span>
                </Link>
              </td>
            </tr>
          ))}
        </AdminTable>
      )}
      <Pager path="/admin/people" q={q} filter={filter === "everyone" ? null : filter} next={next} first={first} />
      <DownloadLink path="/admin/people.csv" q={q} filter={filter === "everyone" ? null : filter} />
    </AdminPage>
  );
}
