/**
 * This file is the list of sites in the administrator area: search, filters,
 * and 50 sites to a page, newest activity first. It links to a site only once
 * the site was published, and never to its repository.
 *
 * @version v1.6.0-beta
 */

import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.sites";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { getLocale } from "~/i18n/i18next.server";
import { SITE_FILTERS, isFirstPage, listSites } from "~/lib/admin-lists.server";
import { dateLabel, dayLabel } from "~/lib/admin-dates";
import { AdminPage, AdminTable, ListControls, Pager, linkClass } from "~/components/features/admin/AdminList";
import { DownloadLink } from "~/components/features/admin/DownloadLink";
import { KIND_LABELS, SiteAddress, SiteViewCell } from "~/components/features/admin/SiteLinks";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 200);
  const filter = SITE_FILTERS.find((f) => f === params.get("filter")) ?? "all";
  const page = params.get("page");
  const now = new Date();
  const locale = await getLocale(request);
  const { total, rows, next } = await listSites(getDb((context.cloudflare.env as Env).DB), { q, filter, page });
  return {
    q,
    filter,
    total,
    next,
    first: isFirstPage(page),
    rows: rows.map((r) => ({
      ...r,
      lastEdited: dayLabel(r.lastEdited, locale, now),
      lastPublished: dateLabel(r.lastPublished, locale),
    })),
  };
}

export default function AdminSites({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation("admin");
  const { q, filter, total, next, first, rows } = loaderData;
  const narrowed = q !== "" || filter !== "all";
  return (
    <AdminPage
      title={t("sites.heading")}
      note={`${t(narrowed ? "sites.matches" : "sites.count", { count: total })} ${t("sites.intro")}`}
    >
      <ListControls
        path="/admin/sites"
        q={q}
        filter={filter}
        placeholder={t("sites.search_placeholder")}
        filters={[
          { key: "all", label: t("sites.filter_all") },
          { key: "courses", label: t("sites.filter_courses") },
          { key: "student", label: t("sites.filter_student") },
          { key: "unpublished", label: t("sites.filter_unpublished") },
        ]}
      />
      {rows.length === 0 ? (
        <p>{t("sites.none")}</p>
      ) : (
        <AdminTable
          label={t("sites.heading")}
          columns={[
            { label: t("sites.col_site") },
            { label: t("sites.col_owner") },
            { label: t("sites.col_kind") },
            { label: t("sites.col_people"), numeric: true },
            { label: t("sites.col_objects"), numeric: true },
            { label: t("lists.last_edited") },
            { label: t("lists.last_published") },
            { label: t("sites.view"), hidden: true },
          ]}
        >
          {rows.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                <span className="block">{r.title ?? t("lists.untitled")}</span>
                <SiteAddress address={r.address} />
              </th>
              <td>
                {r.owner ? (
                  <Link to={`/admin/people/${r.owner.id}`} className={`break-all ${linkClass}`}>{r.owner.login}</Link>
                ) : (
                  t("lists.deleted_account")
                )}
              </td>
              <td>{t(KIND_LABELS[r.kind])}</td>
              <td className="text-right tabular-nums">{r.people}</td>
              <td className="text-right tabular-nums">{r.objects}</td>
              <td>{r.lastEdited ?? t("lists.never")}</td>
              <td>{r.lastPublished ?? t(r.published ? "lists.not_recorded" : "lists.never")}</td>
              <SiteViewCell url={r.url} published={r.published} title={r.title} />
            </tr>
          ))}
        </AdminTable>
      )}
      <Pager path="/admin/sites" q={q} filter={filter === "all" ? null : filter} next={next} first={first} />
      <DownloadLink path="/admin/sites.csv" q={q} filter={filter === "all" ? null : filter} />
      <p className="text-fg-muted">{t("sites.footnote")}</p>
    </AdminPage>
  );
}
