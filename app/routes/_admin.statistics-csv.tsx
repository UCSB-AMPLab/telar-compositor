/**
 * This file serves the statistics of the administrator area as a CSV file,
 * for the range in the address. It is a route without a page, so it carries
 * the administrator check itself, and it answers the same 404 as every other
 * address of the area to anyone who is not an administrator.
 *
 * @version v1.6.0-beta
 */

import type { Route } from "./+types/_admin.statistics-csv";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { parseRange, readStatistics, statisticsCsv } from "~/lib/statistics.server";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const today = new Date().toISOString().slice(0, 10);
  const range = parseRange(new URL(request.url).searchParams, today);
  const stats = await readStatistics(getDb(env.DB), range, today);
  return new Response(statisticsCsv(stats), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="telar-statistics-${range.from}-to-${range.to}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
