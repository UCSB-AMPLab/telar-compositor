/**
 * The rows of requests, as the "To review" page and the overview show them:
 * the kind, the first line, who sent it, when, and the link to its page. A
 * request from telar.org says so beside the sender, because the name is what
 * someone typed there and not an account.
 *
 * @version v1.6.0-beta
 */

import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { AdminTable, Pill, controlClass } from "~/components/features/admin/AdminList";
import type { RequestRow } from "~/lib/requests.server";

/** A row with its date written in the reader's language. */
export type ShownRequest = Pick<RequestRow, "source" | "id" | "title" | "from" | "status"> & { received: string };

export function RequestTable({ label, rows, answered = false }: { label: string; rows: ShownRequest[]; answered?: boolean }) {
  const { t } = useTranslation("admin");
  return (
    <AdminTable
      label={label}
      columns={[
        { label: t("review.column_type") },
        { label: t("review.column_request") },
        { label: t("review.column_from") },
        { label: t("review.column_received") },
        { label: t("review.column_open"), hidden: true },
      ]}
    >
      {rows.map((r) => (
        <tr key={`${r.source}-${r.id}`}>
          <td><Pill tone={r.source === "showcase" ? "cream" : "anil"}>{t(`review.type_${r.source}`)}</Pill></td>
          <td dir="auto" className="max-w-[24rem] truncate">{r.title}</td>
          <td dir="auto" className="max-w-[12rem] truncate">
            {r.source === "telar" ? t("review.from_telar", { name: r.from }) : r.from}
          </td>
          <td className="whitespace-nowrap">
            {r.received}
            {answered && <span className="block text-xs">{t(`review.status_${r.status}`)}</span>}
          </td>
          {/* Stays at the right edge of the screen when the table scrolls sideways. */}
          <td className="sticky right-0 bg-surface text-right">
            <Link
              to={`/admin/review/${r.source}/${encodeURIComponent(r.id)}`}
              aria-label={t("review.open_named", { title: r.title || r.from })}
              className={controlClass}
            >
              {t("review.open")}
            </Link>
          </td>
        </tr>
      ))}
    </AdminTable>
  );
}
