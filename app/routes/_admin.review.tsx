/**
 * This file is the "To review" page of the administrator area: the requests
 * waiting for an answer, the ones an administrator has written to and is
 * waiting on, and the ones already answered, 50 to a page, newest
 * first, merged across every source that has a reader.
 *
 * Dates are written here, in the reader's language. When telar.org does not
 * answer, the page says that its requests could not be read; when this
 * installation has no connection to it, the page says nothing about it.
 *
 * @version v1.6.0-beta
 */

import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.review";
import { requireAdmin } from "~/middleware/admin.server";
import { getLocale } from "~/i18n/i18next.server";
import { getDb } from "~/lib/db.server";
import { agoLabel } from "~/lib/admin-dates";
import { isFirstPage, listRequests, type RequestTab } from "~/lib/requests.server";
import { requestEnv } from "~/lib/showcase.server";
import { AdminPage, Notice, Pager, controlClass } from "~/components/features/admin/AdminList";
import { RequestTable } from "~/components/features/admin/RequestTable";

export const handle = { i18n: ["common", "admin"] };

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter");
  const tab: RequestTab = filter === "answered" || filter === "contacted" ? filter : "waiting";
  const page = params.get("page");
  const locale = await getLocale(request);
  const now = new Date();

  const { rows, next, waiting, contacted, telarOrg } = await listRequests(getDb(env.DB), requestEnv(context.cloudflare), tab, { page, withContacted: true });
  return {
    tab,
    waiting,
    contacted,
    telarOrg,
    next,
    first: isFirstPage(page),
    rows: rows.map((r) => ({
      source: r.source,
      id: r.id,
      title: r.title,
      from: r.from,
      status: r.status,
      received: agoLabel(r.receivedAt, locale, now),
    })),
  };
}

const EMPTY_LABELS: Record<RequestTab, string> = {
  waiting: "review.empty_waiting",
  contacted: "review.empty_contacted",
  answered: "review.empty_answered",
};

export default function AdminReview({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation("admin");
  const { tab, waiting, contacted, telarOrg, rows, next, first } = loaderData;
  const current = (on: boolean) => (on ? "!border-anil-deep !bg-anil-pale" : "");

  return (
    <AdminPage title={t("review.title")} note={t(telarOrg === "absent" ? "review.intro" : "review.intro_telar")}>
      <nav className="flex gap-2" aria-label={t("review.tabs_aria")}>
        <Link
          to="/admin/review"
          className={`${controlClass} ${current(tab === "waiting")}`}
          aria-current={tab === "waiting" ? "true" : undefined}
        >
          {t("review.tab_waiting", { count: waiting })}
        </Link>
        {telarOrg !== "absent" && (
          <Link
            to="/admin/review?filter=contacted"
            className={`${controlClass} ${current(tab === "contacted")}`}
            aria-current={tab === "contacted" ? "true" : undefined}
          >
            {t("review.tab_contacted", { count: contacted })}
          </Link>
        )}
        <Link
          to="/admin/review?filter=answered"
          className={`${controlClass} ${current(tab === "answered")}`}
          aria-current={tab === "answered" ? "true" : undefined}
        >
          {t("review.tab_answered")}
        </Link>
      </nav>

      {telarOrg === "unavailable" && <Notice>{t("review.telar_unavailable")}</Notice>}

      {rows.length > 0 ? (
        <RequestTable label={t("review.table_label")} rows={rows} answered={tab === "answered"} />
      ) : (
        telarOrg !== "unavailable" && (
          <p className="rounded-[0.5rem] border border-gray-200 bg-white px-5 py-4">
            {t(EMPTY_LABELS[tab])}
          </p>
        )
      )}
      <Pager path="/admin/review" q="" filter={tab === "waiting" ? null : tab} next={next} first={first} />
    </AdminPage>
  );
}
