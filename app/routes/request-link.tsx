/**
 * This file is the address that Slack notices link to: `/r/<source>/<id>` for
 * a request, and `/r/load` for the system load. It is an ordinary address
 * outside the administrator area, so a person whose session has ended is sent
 * to sign in and brought back, where the area itself would answer 404.
 *
 * Signed out: to sign-in, returning here; a cookie that no longer works is
 * cleared on the way, or sign-in would not stop there. Administrator: to the
 * request in the area. Anyone else: to their Start page. No answer says what
 * the address is for. A source other than the three below, or an id that is
 * not a plain token, is a 404. That answer is plain text, not the page an
 * unknown address gets, so it shows that links of this form exist, which the
 * redirect to sign-in shows as well. It says nothing about any request.
 *
 * @version v1.6.0-beta
 */

import { redirect } from "react-router";
import type { Route } from "./+types/request-link";
import { readSession, redirectToSignIn } from "~/middleware/auth.server";
import { isAdministrator } from "~/lib/roles.server";

const SOURCES = new Set(["application", "telar", "showcase"]);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function loader({ request, params, context }: Route.LoaderArgs) {
  let here: string;
  let target: string;
  if (params.source === undefined) {
    here = "/r/load";
    target = "/admin/load";
  } else {
    const { source, id } = params;
    if (!SOURCES.has(source) || !id || !ID.test(id)) {
      throw new Response("Not Found", { status: 404 });
    }
    here = `/r/${source}/${id}`;
    target = `/admin/review/${source}/${id}`;
  }

  const read = await readSession(request, context.cloudflare.env as Env);
  if (!read.user) throw await redirectToSignIn(`/signin?returnTo=${encodeURIComponent(here)}`, read);
  throw redirect(isAdministrator(read.user) ? target : "/start");
}
