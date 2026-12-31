/**
 * This file renders the tab bar of the administrator area. Its tabs come from
 * `ADMIN_NAV_ENTRIES`, the one list of pages the area has, so a page is added
 * to the menu with one line there. A page appears in the list only once its
 * route is registered.
 *
 * @version v1.6.0-beta
 */

import { Suspense, useEffect, useRef } from "react";
import { Await, NavLink, useLocation } from "react-router";
import { useTranslation } from "react-i18next";

interface AdminNavEntry {
  key: string;
  to: string;
  /** Key in the `admin` namespace. */
  labelKey: string;
  /** Match the address exactly, so the overview is not active on every page. */
  end?: boolean;
}

export const ADMIN_NAV_ENTRIES: AdminNavEntry[] = [
  { key: "overview", to: "/admin", labelKey: "nav.overview", end: true },
  { key: "review", to: "/admin/review", labelKey: "nav.review" },
  { key: "people", to: "/admin/people", labelKey: "nav.people" },
  { key: "sites", to: "/admin/sites", labelKey: "nav.sites" },
  { key: "statistics", to: "/admin/statistics", labelKey: "nav.statistics" },
  { key: "load", to: "/admin/load", labelKey: "nav.load" },
  { key: "administrators", to: "/admin/administrators", labelKey: "nav.administrators" },
];

function Count({ n }: { n: number }) {
  return n > 0 ? <span className="ml-1">({n})</span> : null;
}

/** The number for a tab, with `more` added once it arrives; until then, and without it, the number alone. */
function TabCount({ n, more }: { n: number; more?: Promise<number | null> | null }) {
  if (!more) return <Count n={n} />;
  return (
    <Suspense fallback={<Count n={n} />}>
      <Await resolve={more} errorElement={<Count n={n} />}>
        {(added) => <Count n={n + (added ?? 0)} />}
      </Await>
    </Suspense>
  );
}

interface AdminNavProps {
  className?: string;
  /** A number to show after the label of a tab, by its key; 0 shows none. */
  counts?: Record<string, number>;
  /** What to add to a tab's number, for a part of it no page waits for. */
  later?: Record<string, Promise<number | null> | null>;
}

export function AdminNav({ className = "", counts = {}, later = {} }: AdminNavProps) {
  const { t } = useTranslation("admin");
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // On a narrow screen the tabs scroll sideways, and the current one can be out of view.
  useEffect(() => {
    const current = nav.current?.querySelector("[aria-current=page]");
    if (!nav.current || !current) return;
    const tab = current.getBoundingClientRect();
    const view = nav.current.getBoundingClientRect();
    if (tab.left < view.left || tab.right > view.right) nav.current.scrollLeft += tab.left - view.left - (view.width - tab.width) / 2;
  }, [pathname]);

  return (
    <div className={`bg-white border-b border-gray-200 ${className}`}>
      <nav ref={nav} className="overflow-x-auto" aria-label={t("nav.aria")}>
        <div className="flex items-center justify-between px-3 sm:px-6">
          <ul className="flex items-center min-w-max gap-0">
            {ADMIN_NAV_ENTRIES.map(({ key, to, labelKey, end }) => (
              <li key={key}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `flex items-center px-4 py-3 font-heading font-semibold text-xs uppercase tracking-wider border-b-2 transition-colors ${
                      isActive
                        ? "text-charcoal border-charcoal"
                        : "text-gray-500 border-transparent hover:text-charcoal"
                    }`
                  }
                >
                  {t(labelKey)}
                  <TabCount n={counts[key] ?? 0} more={later[key]} />
                </NavLink>
              </li>
            ))}
          </ul>
          <a
            href="/start"
            className="px-3 py-3 font-heading font-semibold text-xs uppercase tracking-wider text-gray-500 hover:text-charcoal transition-colors whitespace-nowrap"
          >
            {t("nav.back")}
          </a>
        </div>
      </nav>
    </div>
  );
}
