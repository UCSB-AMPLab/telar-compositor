/**
 * DownloadLink — the link under a list of the administrator area that
 * downloads the whole list as a CSV file, for the search and the filter on
 * screen. It is a plain link, since the file is not a page of the application.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";
import { linkClass } from "~/components/features/admin/AdminList";

interface Props {
  path: string;
  q: string;
  /** Null for the filter an address without one means. */
  filter: string | null;
}

export function DownloadLink({ path, q, filter }: Props) {
  const { t } = useTranslation("admin");
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (filter) query.set("filter", filter);
  const text = query.toString();
  return (
    <p>
      <a href={text ? `${path}?${text}` : path} className={linkClass}>{t("lists.download_csv")}</a>
    </p>
  );
}
