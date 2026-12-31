/**
 * This file is the statistics page of the administrator area: the range
 * links, totals, charts and teaching table for the range in the address.
 *
 * @version v1.6.0-beta
 */

import { useLoaderData } from "react-router";
import type { Route } from "./+types/_admin.statistics";
import { requireAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { parseRange, readStatistics } from "~/lib/statistics.server";
import { StatisticsView } from "~/components/features/admin/StatisticsView";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const today = new Date().toISOString().slice(0, 10);
  const range = parseRange(new URL(request.url).searchParams, today);
  return { stats: await readStatistics(getDb(env.DB), range, today) };
}

export default function AdminStatistics() {
  const { stats } = useLoaderData<typeof loader>();
  return (
    <div className="mx-auto max-w-6xl">
      <StatisticsView stats={stats} basePath="/admin/statistics" />
    </div>
  );
}
