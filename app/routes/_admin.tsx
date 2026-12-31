/**
 * This file is the layout of the administrator area. It sits outside the
 * signed-in `_app` shell, which has no part in these pages and would send a
 * person who is not signed in to the sign-in page, and so show that the area
 * is there.
 *
 * `adminMiddleware` lets only administrators in; the loader below runs the
 * middleware on a direct data request for this layout too, and reads how many
 * requests wait, for the count on the "To review" tab. The requests that wait
 * on telar.org are counted by another service, so their number is a promise
 * the page does not wait for.
 *
 * @version v1.6.0-beta
 */

import { Outlet } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin";
import { adminMiddleware, requireAdmin } from "~/middleware/admin.server";
import { AdminNav } from "~/components/layout/AdminNav";
import { getDb } from "~/lib/db.server";
import { countWaiting } from "~/lib/requests.server";
import { requestEnv } from "~/lib/showcase.server";

export const middleware = [adminMiddleware];
export const handle = { i18n: ["common", "admin"] };

export async function loader({ context }: Route.LoaderArgs) {
  requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const { compositor, telarOrg } = countWaiting(getDb(env.DB), requestEnv(context.cloudflare));
  return { waiting: await compositor, waitingOnTelarOrg: telarOrg };
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  const { t } = useTranslation("admin");

  return (
    <div className="min-h-screen flex flex-col bg-cream">
      <header className="h-14 bg-charcoal flex items-center px-3 sm:px-6 sticky top-0 z-30">
        <a href="/admin" className="flex items-center gap-2.5 hover:opacity-80 transition-opacity">
          <img src="/logo-lila-amarillo.svg" alt="Telar" className="h-9 max-h-9 w-auto shrink-0" />
          <span className="font-heading font-normal text-anil hidden lg:inline" style={{ fontSize: "24px" }}>
            Compositor
          </span>
          <span className="ml-2 px-2 py-0.5 rounded-full bg-anil/20 border border-anil/40 font-heading text-xs text-anil font-semibold tracking-wide uppercase">
            {t("title")}
          </span>
        </a>
      </header>
      <AdminNav className="sticky top-14 z-20" counts={{ review: loaderData.waiting }} later={{ review: loaderData.waitingOnTelarOrg }} />
      <main className="flex-1 px-3 sm:px-6 py-6">
        <Outlet />
      </main>
    </div>
  );
}
