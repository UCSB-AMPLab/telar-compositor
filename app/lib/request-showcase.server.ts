/**
 * The reader of projects sent to the showcase from the form on telar.org.
 *
 * The service holds the projects and decides whether one may be approved:
 * never without the author's agreement, whoever asks. Every change that
 * depends on what the administrator saw carries that state from the page's
 * form, so a page left open cannot undo a later answer. For a decision that is
 * the status and the date of the last one, because a project can be shown and
 * taken down again and have the status it had. A picture is an edit
 * and not an answer, and the last one written stands.
 *
 * Addresses reach the page only when they are of the kind the page may use:
 * http or https for the project's link, https for the picture.
 *
 * @version v1.6.0-beta
 */

import { agoLabel, dateLabel } from "~/lib/admin-dates";
import { requireActor, type AdminAction } from "~/lib/admin-record.server";
import { mailLink } from "~/lib/mail-link";
import { showcaseMailSubject } from "~/lib/mail-subject";
import { firstLine } from "~/lib/request-application.server";
import {
  SITE_READ_LIMIT_MS, callShowcase, hasShowcase, isServiceId, listShowcase, pageOf, whoAnswered, withRecord,
  type Called, type Consent, type ServiceResult, type ShowcaseRow, type ShowcaseService,
} from "~/lib/showcase.server";
import type {
  Answer, Db, Formatting, ListAfter, RequestEnv, RequestRow, RequestSourceReader, RequestStatus, RequestTab, Unavailable,
} from "~/lib/requests.server";
import type { ShowcaseActionData, ShowcaseViewData } from "~/components/features/admin/ShowcaseView";

const STATUS: Record<ShowcaseRow["status"], RequestStatus> = { pending: "waiting", approved: "approved", rejected: "declined" };
/** The state each change leads to: an answer, or the author's agreement. */
const LEADS_TO: Partial<Record<AdminAction, string>> = {
  showcase_approved: "approved",
  showcase_declined: "rejected",
  showcase_taken_down: "rejected",
};
const AGREED: Partial<Record<AdminAction, string>> = {
  showcase_consent_named: "named",
  showcase_consent_anonymous: "anonymous",
};
const CONSENTS: readonly string[] = ["named", "anonymous", "contact_first", "no"];

/** The address, when it is one of the given kinds; null otherwise. */
function addressOf(value: string | null, protocols: readonly string[]): string | null {
  try {
    const url = new URL(value ?? "");
    return protocols.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

async function list(
  _db: Db,
  env: RequestEnv,
  tab: RequestTab,
  after: ListAfter | null,
  limit: number,
): Promise<{ rows: RequestRow[]; unavailable?: boolean }> {
  // A project has no contacted state, so that tab is never asked of the service.
  if (tab === "contacted") return { rows: [] };
  const found = await listShowcase(env, tab);
  if (!found.ok) return { rows: [], unavailable: true };
  const rows = found.value.showcase.map((r) => ({
    source: "showcase" as const,
    id: r.id,
    title: firstLine(r.title),
    from: r.name,
    receivedAt: r.created_at,
    status: STATUS[r.status],
  }));
  return { rows: pageOf(rows, after, limit) };
}

async function countWaiting(_db: Db, env: RequestEnv): Promise<number | null> {
  const found = await listShowcase(env, "waiting");
  return found.ok ? found.value.showcase.length : null;
}

const whoAnsweredProject = (db: Db, id: string, state: string) =>
  whoAnswered(db, { type: "showcase", ref: id }, state, CONSENTS.includes(state) ? AGREED : LEADS_TO);

async function read(db: Db, env: RequestEnv, id: string, fmt: Formatting): Promise<ShowcaseViewData | Unavailable | null> {
  const found = await callShowcase(env, (service) => service.showcase(id));
  if (!found.ok) return { unavailable: true };
  const r = found.value;
  if (!r) return null;
  const answer = r.status === "pending" ? null : await whoAnsweredProject(db, id, r.status);
  return {
    status: r.status,
    reviewedAt: r.reviewed_at,
    title: r.title,
    url: r.url,
    link: addressOf(r.url, ["https:", "http:"]),
    description: r.description,
    context: r.context,
    contextDetail: r.context_detail,
    language: r.language,
    languageOther: r.language_other,
    authorship: r.authorship,
    method: r.method,
    name: r.name,
    email: r.email,
    feedback: r.feedback,
    version: r.telar_version,
    consent: r.consent,
    picture: addressOf(r.image_url, ["https:"]),
    pictureChosen: Boolean(r.image_locked),
    received: agoLabel(r.created_at, fmt.locale, fmt.now),
    mail: mailLink(r.email, showcaseMailSubject(r.language)),
    answer: r.status === "pending" ? null : { by: answer?.by ?? null, at: dateLabel(answer?.at ?? r.reviewed_at, fmt.locale) },
  };
}

type Change = {
  action: AdminAction;
  done: Extract<ShowcaseActionData, { done: string }>["done"];
  call: (service: ShowcaseService) => Promise<ServiceResult>;
  /** Left out, the usual limit of a call. */
  limitMs?: number;
};

/** What a button does; null for a form no page of ours sends. */
function changeOf(id: string, form: FormData): Change | null {
  const intent = form.get("intent");
  const from = form.get("from");
  // The date of the last decision the page showed: empty when it showed none, and undefined in a form without it.
  const date = form.get("seen");
  const seen = typeof date === "string" ? date || null : undefined;
  switch (intent) {
    case "approve":
      if (seen === undefined || (from !== "pending" && from !== "rejected")) return null;
      return { action: "showcase_approved", done: "approved", call: (s) => s.approve(id, from, seen) };
    case "decline":
      if (seen === undefined) return null;
      if (from === "pending") return { action: "showcase_declined", done: "declined", call: (s) => s.decline(id, from, seen) };
      if (from === "approved") return { action: "showcase_taken_down", done: "taken_down", call: (s) => s.decline(id, from, seen) };
      return null;
    case "consent_named":
    case "consent_anonymous": {
      if (typeof from !== "string" || !CONSENTS.includes(from)) return null;
      const consent = intent === "consent_named" ? "named" : "anonymous";
      return { action: `showcase_${intent}`, done: "consent", call: (s) => s.setConsent(id, consent, from as Consent) };
    }
    case "picture_set": {
      const url = String(form.get("url") ?? "").trim();
      return { action: "showcase_picture_set", done: "picture_set", call: (s) => s.setPicture(id, url) };
    }
    case "picture_automatic":
      return {
        action: "showcase_picture_automatic", done: "picture_automatic", limitMs: SITE_READ_LIMIT_MS,
        call: (s) => s.useAutomaticPicture(id),
      };
    default:
      return null;
  }
}

async function act(
  db: Db,
  env: RequestEnv,
  { id, adminId, form }: { id: string; adminId: number; form: FormData },
): Promise<Answer> {
  const change = changeOf(id, form);
  if (!change) throw new Response("Not Found", { status: 404 });
  const url = String(form.get("url") ?? "");
  const answer = (data: ShowcaseActionData): Answer => ({ data });

  const result: Called<ServiceResult> = await withRecord(
    db,
    { adminId, action: change.action, subjectType: "showcase", subjectRef: id },
    () => callShowcase(env, change.call, change.limitMs),
  );
  if (!result.ok) return answer({ error: "unknown", url });
  if (result.value.ok) return answer({ done: change.done });
  const { reason, status } = result.value;
  if (reason === "not_found") return answer({ error: "gone", url });
  if (reason === "already") {
    const state = status ?? "rejected";
    const answered = await whoAnsweredProject(db, id, state);
    // Last, so that nobody who stopped being an administrator meanwhile gets a name.
    await requireActor(db, adminId);
    return answer({ error: "already", state, by: answered?.by ?? null, url });
  }
  return answer({ error: reason, url });
}

export const showcaseReader: RequestSourceReader = {
  source: "showcase",
  present: hasShowcase,
  isId: isServiceId,
  list,
  countWaiting,
  read,
  act,
};
