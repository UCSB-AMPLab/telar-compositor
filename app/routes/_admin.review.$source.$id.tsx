/**
 * This file is one request's page in the administrator area, at
 * `/admin/review/<source>/<id>`. The source's reader (`requests.server.ts`)
 * decides whether the id has the form its ids have, reads the request for its
 * view, and answers its buttons; a source with no reader, an id of the wrong
 * form, and an id with nothing behind it are all a 404. A source in another
 * service that does not answer is data as well, and its view says so.
 *
 * The action reads the result of the change, not the page: when another
 * administrator answered first, nothing changes and the answer names who
 * answered and what they decided. Every refusal comes back as data for the
 * page to show, and the page keeps what the administrator typed. A decision
 * on an application, and an approved account for a request from telar.org,
 * redirect to the page, which then shows it; the other answers are data, and
 * the page is read again. After an answer that finds the
 * request gone the route does not load the page again, because it would be a
 * 404 and would replace the answer.
 *
 * @version v1.6.0-beta
 */

import { redirect, type ShouldRevalidateFunctionArgs } from "react-router";
import type { ComponentType } from "react";
import type { Route } from "./+types/_admin.review.$source.$id";
import { adminContext, notFound, refuseFormerAdmin, requireAdmin, requireStillAdmin } from "~/middleware/admin.server";
import { getLocale } from "~/i18n/i18next.server";
import { getDb } from "~/lib/db.server";
import { getRequest, readerOf, type RequestSource } from "~/lib/requests.server";
import { requestEnv } from "~/lib/showcase.server";
import { ApplicationView } from "~/components/features/admin/ApplicationView";
import { ShowcaseView } from "~/components/features/admin/ShowcaseView";
import { TelarRequestView } from "~/components/features/admin/TelarRequestView";

export const handle = { i18n: ["common", "admin"] };

/** The view of each source's request. */
// biome-ignore lint/suspicious/noExplicitAny: each view takes its own source's data
const VIEWS: Partial<Record<RequestSource, ComponentType<{ request: any; actionData?: any }>>> = {
  application: ({ request, actionData }) => <ApplicationView application={request} actionData={actionData} />,
  telar: TelarRequestView,
  showcase: ShowcaseView,
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { id: adminId } = requireAdmin(context);
  const env = context.cloudflare.env as Env;
  const locale = await getLocale(request);
  const found = await getRequest(getDb(env.DB), requestEnv(context.cloudflare), params.source, params.id, {
    locale,
    now: new Date(),
    adminId,
    query: new URL(request.url).searchParams,
  });
  if (!found) throw notFound();
  return found;
}

export async function action({ request, params, context }: Route.ActionArgs) {
  requireAdmin(context);
  const admin = context.get(adminContext)!;
  const env = context.cloudflare.env as Env;
  const bindings = requestEnv(context.cloudflare);
  const reader = readerOf(params.source, bindings);
  if (!reader || !reader.isId(params.id)) throw notFound();

  const db = getDb(env.DB);
  const form = await request.formData();
  await requireStillAdmin(db, admin.id);

  const answer = await reader.act(db, bindings, {
    id: params.id,
    adminId: admin.id,
    form,
    fmt: { locale: await getLocale(request), now: new Date() },
  }).catch(refuseFormerAdmin);
  if ("redirect" in answer) throw redirect(answer.redirect);
  return answer.data;
}

/** A request that an answer found gone is not read again: the page would be a 404. */
export function shouldRevalidate({ actionResult, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  if ((actionResult as { error?: string } | undefined)?.error === "gone") return false;
  return defaultShouldRevalidate;
}

export default function AdminRequest({ loaderData, actionData }: Route.ComponentProps) {
  const View = VIEWS[loaderData.source];
  if (!View) return null;
  // A view of its own for each request, so nothing opened or typed on one is on the next.
  return <View key={`${loaderData.source} ${loaderData.id}`} request={loaderData.request} actionData={actionData} />;
}
