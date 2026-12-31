/**
 * This module is the request handler in front of React Router. It answers an
 * address of the administrator area, for anyone who is not an administrator,
 * exactly as it answers an address that does not exist.
 *
 * React Router matches the address before the area's own check runs, so the
 * 404 that check throws still names the matched routes in the page's HTML, in
 * the data answer and in the route manifest. Here, a request that names the
 * area is handed to one of two handlers: the whole application for an
 * administrator, or the application without the area's layout, and so without
 * any page under it, for everyone else. The second answers from the address as
 * it was sent, so nothing has to be rewritten or filtered afterwards.
 *
 * This is not the guard: `adminMiddleware` and `requireAdmin` are, and they
 * run on every request that reaches the area. Only a request that names the
 * area costs a session and database read here.
 *
 * @version v1.6.0-beta
 */

import { createRequestHandler, matchRoutes } from "react-router";
import type { RouterContextProvider, ServerBuild } from "react-router";
import { isAdministrator } from "~/lib/roles.server";
import { readSignedInUser } from "~/middleware/auth.server";

/** The layout every page of the area sits under. */
const ADMIN_LAYOUT = "routes/_admin";
const MANIFEST_PATH = "/__manifest";
const NO_STORE = "private, no-store";

/**
 * Whether the router could take this path for one in the area. The first
 * segment decides, and `matchRoutes` compares it as the router does: decoded,
 * and in any case. Looking no further leaves nothing after it to parse
 * differently. A path that is under /admin and has no page is included.
 */
function isAdminPath(pathname: string): boolean {
  const first = pathname.replace(/\.data$/, "").split("/").find(Boolean);
  return first !== undefined && matchRoutes([{ path: "/admin" }], `/${first}`) !== null;
}

/** Whether the request is for the area, or asks the manifest about it. */
export function namesAdminArea(url: URL): boolean {
  if (url.pathname !== MANIFEST_PATH) return isAdminPath(url.pathname);
  return (url.searchParams.get("paths") ?? "").split(",").some(isAdminPath);
}

/**
 * Whether the area may answer. When the database refuses the read, a page may:
 * its own check then meets the same refusal, and an administrator is shown an
 * error and not told that the page does not exist, on the day they need it.
 * During such a failure, someone with a session cookie can tell the address
 * from an unknown one; they still reach nothing. The manifest has no check of
 * its own, so it then answers without the area.
 */
async function areaMayAnswer(request: Request, context: RouterContextProvider, manifest: boolean): Promise<boolean> {
  try {
    return isAdministrator(await readSignedInUser(request, context.cloudflare.env));
  } catch {
    return !manifest; // A page's own check logs and counts the failure.
  }
}

function withoutStoring(response: Response): Response {
  const answer = new Response(response.body, response);
  answer.headers.set("Cache-Control", NO_STORE);
  return answer;
}

/** React Router walks its route lists from the root, so without the layout it reaches no page under it. */
function withoutLayout<T extends object>(routes: T): T {
  const { [ADMIN_LAYOUT as keyof T]: _layout, ...others } = routes;
  return others as T;
}

export function createGatedRequestHandler(loadBuild: () => Promise<ServerBuild>, mode?: string) {
  const whole = createRequestHandler(loadBuild, mode);
  const withoutAdmin = createRequestHandler(async () => {
    const build = await loadBuild();
    // The server matches with the first list, and renders with the second.
    return {
      ...build,
      routes: withoutLayout(build.routes),
      assets: { ...build.assets, routes: withoutLayout(build.assets.routes) },
    };
  }, mode);

  return async (request: Request, context: RouterContextProvider): Promise<Response> => {
    const url = new URL(request.url);
    const named = namesAdminArea(url);
    const manifest = named && url.pathname === MANIFEST_PATH;
    const admin = named && (await areaMayAnswer(request, context, manifest));
    const response = await (named && !admin ? withoutAdmin : whole)(request, context);
    // Everything an administrator is sent from the area, and every 404 of the
    // site: a header on the area's 404 alone would tell it from the others.
    // The manifest's answer about the area, whoever asks: React Router lets it
    // be kept for a year, and a browser would reuse the one without the area
    // after its person became an administrator.
    return admin || manifest || response.status === 404 ? withoutStoring(response) : response;
  };
}
