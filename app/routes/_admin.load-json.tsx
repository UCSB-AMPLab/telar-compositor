/**
 * This file serves the System load reading as JSON, for the page to reread
 * once a minute without going through the area's layout. It is a route
 * without a page, so it carries the administrator check itself, and it
 * answers the same 404 as every other address of the area to anyone who is
 * not an administrator.
 *
 * @version v1.6.0-beta
 */

import type { Route } from "./+types/_admin.load-json";
import { requireAdmin } from "~/middleware/admin.server";
import { readLoadReading } from "~/lib/load-reading.server";

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  const reading = await readLoadReading(context.cloudflare.env as Env, request);
  return new Response(JSON.stringify(reading), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
