/**
 * This file is the overview page of the administrator area: the load, what is
 * waiting for an answer, four figures, and the latest activity on every site.
 * Activity names the site, the person, and the kind of change, and never the
 * item.
 *
 * What waits is the start of the "To review" list, of every kind. When
 * telar.org does not answer, the page says so, and never that nothing waits.
 * The load line is reread every minute while the tab is visible; the rest of
 * the page is not.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin._index";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { getLocale } from "~/i18n/i18next.server";
import { OVERVIEW_REQUESTS, readOverview, recentActivity } from "~/lib/admin-lists.server";
import { agoLabel } from "~/lib/admin-dates";
import { readLoad } from "~/lib/load-report";
import { listRequests } from "~/lib/requests.server";
import { requestEnv } from "~/lib/showcase.server";
import { useLoadReading } from "~/hooks/use-load-reading";
import { LoadLine } from "~/components/features/admin/LoadState";
import { AdminPage, AdminSection, AdminTable, Notice } from "~/components/features/admin/AdminList";
import { RequestTable } from "~/components/features/admin/RequestTable";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const db = getDb(env.DB);
  const now = new Date();
  const [overview, review, activity, locale, load] = await Promise.all([
    readOverview(db, now), listRequests(db, requestEnv(context.cloudflare), "waiting"),
    recentActivity(db, 10), getLocale(request), readLoad(env),
  ]);
  return {
    // The three figures its line shows, and not the day behind them.
    load: load && { state: load.state, editing: load.editing, refused24h: load.refused24h },
    loadAt: Date.now(),
    ...overview,
    waiting: review.waiting,
    telarOrg: review.telarOrg,
    requests: review.rows.slice(0, OVERVIEW_REQUESTS).map((r) => ({ ...r, received: agoLabel(r.receivedAt, locale, now) })),
    activity: activity.map((a) => ({ ...a, at: agoLabel(a.at, locale, now) })),
  };
}

/** The kinds of change, by verb and what it was done to. */
const ACTIVITY_LABELS: Record<string, string> = {
  "edited story": "overview.edited_story",
  "edited object": "overview.edited_object",
  "edited term": "overview.edited_term",
  "edited page": "overview.edited_page",
  "edited config": "overview.edited_config",
  "added story": "overview.added_story",
  "added object": "overview.added_object",
  "added term": "overview.added_term",
  "added page": "overview.added_page",
  "created site": "overview.created_site",
  "synced site": "overview.synced_site",
  "published site": "overview.published_site",
};

function FigureTile({ label, value, note }: { label: string; value: number; note: string }) {
  const { i18n } = useTranslation("admin");
  return (
    <div className="rounded-lg border border-border bg-surface px-5 py-4">
      <p className="text-fg-muted">{label}</p>
      <p className="mt-1 font-heading text-3xl font-semibold">{value.toLocaleString(i18n.language)}</p>
      <p className="mt-1 text-fg-muted">{note}</p>
    </div>
  );
}

export default function AdminOverview({ loaderData: o }: Route.ComponentProps) {
  const { t } = useTranslation("admin");
  // The load line is reread quietly; the lists are not.
  const { load } = useLoadReading({ load: o.load, at: o.loadAt });
  return (
    <AdminPage title={t("overview.heading")}>
      <LoadLine load={load} />
      <AdminSection title={o.waiting === 0 ? t("overview.to_review") : t("overview.to_review_count", { waiting: o.waiting })}>
        {o.telarOrg === "unavailable" && <Notice>{t("review.telar_unavailable")}</Notice>}
        {o.requests.length > 0 ? (
          <RequestTable label={t("overview.to_review")} rows={o.requests} />
        ) : (
          o.telarOrg !== "unavailable" && <p>{t("overview.nothing_waiting")}</p>
        )}
      </AdminSection>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <FigureTile label={t("people.heading")} value={o.people} note={t("overview.joined", { count: o.joined })} />
        <FigureTile label={t("sites.heading")} value={o.sites} note={t("overview.changed", { count: o.changed })} />
        <FigureTile label={t("people.filter_instructors")} value={o.instructors} note={t("overview.with_access")} />
        <FigureTile label={t("sites.filter_courses")} value={o.courses} note={t("overview.with_student_sites", { count: o.studentSites })} />
      </div>

      <AdminSection title={t("overview.activity")}>
        {o.activity.length === 0 ? (
          <p>{t("overview.no_activity")}</p>
        ) : (
          <AdminTable
            label={t("overview.activity")}
            columns={[
              { label: t("sites.col_site") },
              { label: t("overview.col_what") },
              { label: t("overview.col_who") },
              { label: t("person.col_when") },
            ]}
          >
            {o.activity.map((a) => (
              <tr key={a.id}>
                <th scope="row">{a.site ?? t("lists.untitled")}</th>
                <td>{t(ACTIVITY_LABELS[`${a.verb} ${a.entityType}`] ?? "overview.changed_site")}</td>
                <td>{a.person ? a.person.name ?? t("lists.deleted_account") : t("overview.nobody")}</td>
                <td className="whitespace-nowrap">{a.at}</td>
              </tr>
            ))}
          </AdminTable>
        )}
      </AdminSection>
    </AdminPage>
  );
}
