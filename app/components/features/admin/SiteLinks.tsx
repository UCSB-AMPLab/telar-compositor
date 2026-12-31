/**
 * SiteLinks — how the lists of the administrator area show a site's web
 * address and its "View site" link. The address of a site is given only once
 * the site was published, so a site that was not has none to show here, since
 * it can name a private repository.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";
import { linkClass } from "~/components/features/admin/AdminList";

export const KIND_LABELS = { site: "sites.kind_site", course: "sites.kind_course", student: "sites.kind_student" } as const;

/** The address under a site's title; nothing for a site with none. */
export function SiteAddress({ address }: { address: string | null }) {
  return address ? <span className="break-all text-fg-muted">{address}</span> : null;
}

/** The cell with the link that opens the published site, or the reason there is none. */
export function SiteViewCell({ url, published, title }: { url: string | null; published: boolean; title: string | null }) {
  const { t } = useTranslation("admin");
  return (
    <td className="whitespace-nowrap">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className={linkClass}>
          {t("sites.view")} <span className="sr-only">{title ?? t("lists.untitled")}</span>
        </a>
      ) : (
        t(published ? "sites.no_address" : "sites.not_published")
      )}
    </td>
  );
}
