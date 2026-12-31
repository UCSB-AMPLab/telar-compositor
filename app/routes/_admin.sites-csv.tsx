/**
 * This file serves the list of sites of the administrator area as a CSV file,
 * for the search and the filter in the address. It is a route without a page,
 * so it carries the administrator check itself, and it answers the same 404 as
 * every other address of the area to anyone who is not an administrator.
 *
 * @version v1.6.0-beta
 */

import type { Route } from "./+types/_admin.sites-csv";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { SITE_FILTERS } from "~/lib/admin-lists.server";
import { sitesCsv } from "~/lib/admin-downloads.server";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 200);
  const filter = SITE_FILTERS.find((f) => f === params.get("filter")) ?? "all";
  const body = await sitesCsv(getDb((context.cloudflare.env as Env).DB), { q, filter });
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="telar-sites-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
