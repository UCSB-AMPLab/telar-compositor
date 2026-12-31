/**
 * This file is the Administrators page of the administrator area. It lists
 * the administrators with who added each and when, adds one by GitHub
 * username among existing accounts, removes one after a confirmation that
 * names the person, and shows the record of what administrators have done,
 * 50 lines at a time. A line about a project links with its title,
 * which the showcase service gives each time and this page never keeps.
 *
 * An action reads the result of its own change. When another administrator
 * acted first, the answer says who and what, and nothing is changed again.
 * The superadmin has no remove button.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, useState } from "react";
import { Form, Link, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { sql } from "drizzle-orm";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.administrators";
import { notFound, refuseFormerAdmin, requireAdmin, requireStillAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { getLocale } from "~/i18n/i18next.server";
import { dateLabel } from "~/lib/admin-dates";
import { requestLinkOf, reviewPath, type RequestLink } from "~/lib/admin-links";
import {
  addAdministrator,
  listAdminActions,
  removeAdministrator,
  type PersonShown,
} from "~/lib/admin-record.server";
import { callShowcase, requestEnv } from "~/lib/showcase.server";
import type { RequestEnv } from "~/lib/requests.server";
import { Button } from "~/components/ui/Button";
import { Dialog } from "~/components/ui/Dialog";

export const handle = { i18n: ["common", "admin"] };

const PAGE = 50;
/** Longest text shown for a title, which a stranger wrote. */
const TITLE_SHOWN = 120;
/** How long the page waits for the titles. It reads well enough without them. */
const TITLES_LIMIT_MS = 1_000;

type Notice =
  | { kind: "added" | "removed" | "no_account" | "ambiguous" | "empty" | "superadmin" | "suspended" | "not_found"; name?: string; username?: string }
  | { kind: "already_added" | "already_removed"; name: string; by: string | null };

interface AdministratorRow {
  id: number;
  name: string;
  login: string;
  since: string;
  addedBy: { kind: "setup" } | { kind: "you" } | { kind: "deleted" } | { kind: "person"; name: string };
  isSuperadmin: boolean;
  isYou: boolean;
}

type About =
  | { kind: "person"; person: PersonShown; link?: RequestLink }
  | { kind: "link"; source: "telar" | "showcase"; ref: string; title?: string }
  | { kind: "none" };

interface RecordLine {
  id: number;
  action: string;
  outcome: string;
  administrator: PersonShown;
  about: About;
  when: string;
}

interface Row {
  id: number;
  github_login: string;
  github_name: string | null;
  admin_since: string;
  admin_added_by: number | null;
  by_name: string | null;
  by_login: string | null;
  by_deleted: string | null;
}

function shown(p: { github_name: string | null; github_login: string }): string {
  return p.github_name || p.github_login;
}

/** Name and GitHub username together, for a notice: usernames can look alike. */
function labelled(p: { github_name: string | null; github_login: string }): string {
  return p.github_name ? `${p.github_name} (@${p.github_login})` : `@${p.github_login}`;
}

/**
 * The titles of the projects in these lines, asked of the showcase service
 * each time: they are never stored here. Empty when there are no such lines,
 * and when the service is absent, slow, fails, or is an older one without the
 * method. A stranger wrote them, so they are cut short, and never logged.
 *
 * A request to teach keeps its plain line. The name of its sender would stand
 * beside the line of the account that got access, also after that account is
 * deleted.
 */
async function shownTitles(env: RequestEnv, lines: Array<{ subjectType: string; subjectRef: string }>): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const ids = [...new Set(lines.filter((l) => l.subjectType === "showcase").map((l) => l.subjectRef))];
  if (ids.length === 0) return titles;
  const answer = await callShowcase(env, (service) => service.titles(ids), TITLES_LIMIT_MS);
  if (!answer.ok || typeof answer.value !== "object" || answer.value === null) return titles;
  for (const id of ids) {
    const text: unknown = answer.value[id];
    const letters = typeof text === "string" ? [...text.trim()] : [];
    if (letters.length > TITLE_SHOWN) titles.set(id, `${letters.slice(0, TITLE_SHOWN).join("")}…`);
    else if (letters.length > 0) titles.set(id, letters.join(""));
  }
  return titles;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const me = requireAdmin(context);
  const db = getDb((context.cloudflare.env as Env).DB);
  const locale = await getLocale(request);
  const stamp = (iso: string) => dateLabel(iso, locale) ?? "";

  const rows = await db.all<Row>(sql`
    SELECT u.id, u.github_login, u.github_name, u.admin_since, u.admin_added_by,
      a.github_name AS by_name, a.github_login AS by_login, a.deleted_at AS by_deleted
    FROM users u LEFT JOIN users a ON a.id = u.admin_added_by
    WHERE u.admin_since IS NOT NULL AND u.deleted_at IS NULL
    ORDER BY u.admin_since, u.id`);
  const administrators: AdministratorRow[] = rows.map((r) => ({
    id: r.id,
    name: shown(r),
    login: r.github_login,
    since: stamp(r.admin_since),
    addedBy:
      r.admin_added_by === null
        ? { kind: "setup" }
        : r.admin_added_by === me.id
          ? { kind: "you" }
          : r.by_deleted || r.by_login === null
            ? { kind: "deleted" }
            : { kind: "person", name: shown({ github_name: r.by_name, github_login: r.by_login }) },
    isSuperadmin: r.admin_added_by === null,
    isYou: r.id === me.id,
  }));

  const beforeParam = Number(new URL(request.url).searchParams.get("before"));
  const before = Number.isInteger(beforeParam) && beforeParam > 0 ? beforeParam : undefined;
  const lines = await listAdminActions(db, { before, limit: PAGE + 1 });
  const older = lines.length > PAGE;
  const page = lines.slice(0, PAGE);
  const appIds = page.filter((l) => l.subjectType === "application").map((l) => Number(l.subjectRef)).filter(Number.isInteger);
  const applicants = new Map<number, PersonShown>();
  if (appIds.length > 0) {
    const found = await db.all<{ id: number; uid: number; github_name: string | null; github_login: string; deleted_at: string | null }>(sql`
      SELECT a.id, u.id AS uid, u.github_name, u.github_login, u.deleted_at
      FROM instructor_applications a JOIN users u ON u.id = a.user_id
      WHERE a.id IN (${sql.join(appIds.map((i) => sql`${i}`), sql`, `)})`);
    for (const f of found) {
      applicants.set(f.id, f.deleted_at ? { id: f.uid, name: null, deleted: true } : { id: f.uid, name: shown(f), deleted: false });
    }
  }
  const titles = await shownTitles(requestEnv(context.cloudflare), page);
  const record = page.map((l): RecordLine => {
    let about: About = { kind: "none" };
    if (l.subjectType === "user" && l.subject) {
      const link = requestLinkOf(l);
      about = link ? { kind: "person", person: l.subject, link } : { kind: "person", person: l.subject };
    } else if (l.subjectType === "application") {
      const who = applicants.get(Number(l.subjectRef));
      const link = who && !who.deleted ? requestLinkOf(l) : null;
      about = who
        ? { kind: "person", person: who, ...(link ? { link } : {}) }
        : { kind: "person", person: { id: 0, name: null, deleted: true } };
    } else if (l.subjectType === "telar_request") about = { kind: "link", source: "telar", ref: l.subjectRef };
    else if (l.subjectType === "showcase") about = { kind: "link", source: "showcase", ref: l.subjectRef, title: titles.get(l.subjectRef) };
    return {
      id: l.id,
      action: l.action,
      outcome: l.outcome,
      administrator: l.administrator,
      about,
      when: stamp(l.createdAt),
    };
  });

  return {
    administrators,
    record,
    olderBefore: older ? record[record.length - 1].id : null,
    meId: me.id,
  };
}

async function accountNamed(db: ReturnType<typeof getDb>, id: number): Promise<{ name: string; label: string; deleted: boolean } | null> {
  const [r] = await db.all<{ github_login: string; github_name: string | null; deleted_at: string | null }>(
    sql`SELECT github_login, github_name, deleted_at FROM users WHERE id = ${id}`,
  );
  return r ? { name: shown(r), label: labelled(r), deleted: Boolean(r.deleted_at) } : null;
}

type Db = ReturnType<typeof getDb>;

/** Who made the account an administrator, from its row, or null when nobody is named. */
async function whoAdded(db: Db, userId: number): Promise<string | null> {
  const [now] = await db.all<{ admin_added_by: number | null }>(sql`SELECT admin_added_by FROM users WHERE id = ${userId}`);
  const by = now?.admin_added_by ? await accountNamed(db, now.admin_added_by) : null;
  return by && !by.deleted ? by.label : null;
}

/** The answer to the add form: the account named, made an administrator when it can be. */
async function addIntent(db: Db, meId: number, form: FormData): Promise<{ notice: Notice }> {
  const username = String(form.get("username") ?? "").trim().replace(/^@/, "");
  if (!username) return { notice: { kind: "empty" } };
  const matches = await db.all<{ id: number; github_login: string; github_name: string | null }>(
    sql`SELECT id, github_login, github_name FROM users
      WHERE lower(github_login) = lower(${username}) AND deleted_at IS NULL ORDER BY id LIMIT 2`,
  );
  if (matches.length === 0) return { notice: { kind: "no_account", username } };
  if (matches.length > 1) return { notice: { kind: "ambiguous", username } };
  const [target] = matches;
  const result = await addAdministrator(db, meId, target.id);
  const name = labelled(target);
  if (result === "ok") return { notice: { kind: "added", name } };
  if (result === "already") return { notice: { kind: "already_added", name, by: await whoAdded(db, target.id) } };
  if (result === "suspended") return { notice: { kind: "suspended", name } };
  return { notice: { kind: "no_account", username } };
}

/** Who removed the administrator first, from the record, or null when nobody is named. */
async function whoRemoved(db: Db, userId: number): Promise<string | null> {
  const history = await listAdminActions(db, { subject: { type: "user", ref: String(userId) }, limit: 50 });
  const removal = history.find((l) => l.action === "administrator_removed");
  const added = history.find((l) => l.action === "administrator_added");
  const current = removal && (!added || removal.id > added.id) && !removal.administrator.deleted ? removal : null;
  return current ? ((await accountNamed(db, current.administrator.id))?.label ?? null) : null;
}

/** The answer to the remove form; removing oneself leaves the area. */
async function removeIntent(db: Db, meId: number, form: FormData): Promise<{ notice: Notice }> {
  const userId = Number(form.get("user_id"));
  if (!Number.isInteger(userId) || userId <= 0) return { notice: { kind: "not_found" } };
  const person = await accountNamed(db, userId);
  const result = await removeAdministrator(db, meId, userId);
  if (!person || result === "not_found") return { notice: { kind: "not_found" } };
  if (result === "superadmin") return { notice: { kind: "superadmin", name: person.label } };
  if (result === "already") {
    return { notice: { kind: "already_removed", name: person.label, by: await whoRemoved(db, userId) } };
  }
  if (userId === meId) throw redirect("/start");
  return { notice: { kind: "removed", name: person.label } };
}

export async function action({ request, context }: Route.ActionArgs) {
  const me = requireAdmin(context);
  const db = getDb((context.cloudflare.env as Env).DB);
  const form = await request.formData();
  await requireStillAdmin(db, me.id);
  const intent = form.get("intent");

  try {
    if (intent === "add") return await addIntent(db, me.id, form);
    if (intent === "remove") return await removeIntent(db, me.id, form);
  } catch (err) {
    refuseFormerAdmin(err);
  }
  // Neither form: the page sends no other intent.
  throw notFound();
}

function administratorNoticeText(t: (key: string, options?: Record<string, unknown>) => string, notice: Notice): string {
  if (notice.kind === "already_added" || notice.kind === "already_removed") {
    const key = `administrators.notice.${notice.kind}${notice.by ? "" : "_nobody"}`;
    return t(key, { name: notice.name, by: notice.by ?? "" });
  }
  return t(`administrators.notice.${notice.kind}`, {
    name: "name" in notice ? (notice.name ?? "") : "",
    username: "username" in notice ? (notice.username ?? "") : "",
  });
}

function PersonName({ person, meId }: { person: PersonShown; meId: number }) {
  const { t } = useTranslation("admin");
  if (person.deleted) return <>{t("administrators.deleted_account")}</>;
  if (person.id === meId) return <>{t("administrators.you")}</>;
  return <>{person.name}</>;
}

function RecordAbout({ about, meId }: { about: About; meId: number }) {
  const { t } = useTranslation("admin");
  if (about.kind === "person") {
    if (!about.link) return <PersonName person={about.person} meId={meId} />;
    return (
      <span className="block">
        <PersonName person={about.person} meId={meId} />
        <Link to={reviewPath(about.link)} className="block underline">
          {t(about.link.source === "application" ? "administrators.about_application" : "administrators.about_telar")}
        </Link>
      </span>
    );
  }
  if (about.kind === "link") {
    const to = `/admin/review/${about.source}/${encodeURIComponent(about.ref)}`;
    const kind = t(`administrators.about_${about.source}`);
    if (!about.title) {
      return <Link to={to} className="underline">{kind}</Link>;
    }
    return (
      <span className="block max-w-[16rem]">
        <Link to={to} dir="auto" className="underline [overflow-wrap:anywhere]">{about.title}</Link>
        <span className="block text-xs text-gray-500">{kind}</span>
      </span>
    );
  }
  return <>{t("administrators.about_none")}</>;
}

export default function AdministratorsPage() {
  const { t } = useTranslation("admin");
  const { administrators, record, olderBefore, meId } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AdministratorRow | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const addAreaRef = useRef<HTMLDivElement>(null);
  const [returnToAdd, setReturnToAdd] = useState(false);

  // Focus goes to the notice once an action has answered, because the control
  // that was used has closed or left the page.
  useEffect(() => {
    if (result?.notice) noticeRef.current?.focus();
  }, [result]);
  // And to the add button when the form is closed without sending it.
  useEffect(() => {
    if (returnToAdd && !adding) {
      addAreaRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      setReturnToAdd(false);
    }
  }, [returnToAdd, adding]);

  const addedBy = (a: AdministratorRow) => {
    if (a.addedBy.kind === "setup") return t("administrators.added_by_setup");
    if (a.addedBy.kind === "you") return t("administrators.you");
    if (a.addedBy.kind === "deleted") return t("administrators.deleted_account");
    return a.addedBy.name;
  };

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="font-heading font-semibold text-2xl text-charcoal">{t("administrators.title")}</h1>
      <p className="mt-2 text-sm text-gray-600">{t("administrators.intro")}</p>

      <p
        ref={noticeRef}
        role="status"
        tabIndex={-1}
        className={result?.notice ? "mt-6 mb-4 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm text-charcoal" : "sr-only"}
      >
        {result?.notice ? administratorNoticeText(t, result.notice as Notice) : ""}
      </p>

      <div className="mt-6 overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#fff6ef] font-heading text-xs font-semibold text-charcoal">
            <tr>
              <th scope="col" className="px-4 py-3">{t("administrators.col_person")}</th>
              <th scope="col" className="px-4 py-3">{t("administrators.col_since")}</th>
              <th scope="col" className="px-4 py-3">{t("administrators.col_added_by")}</th>
              <th scope="col" className="px-4 py-3"><span className="sr-only">{t("administrators.col_actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {administrators.map((a) => (
              <tr key={a.id} className="border-t border-gray-200">
                <th scope="row" className="px-4 py-3 font-normal">
                  {a.isYou ? t("administrators.you") : a.name}
                  {a.name !== a.login && !a.isYou ? <span className="ml-2 text-gray-500">@{a.login}</span> : null}
                  {a.isSuperadmin ? (
                    <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{t("administrators.superadmin")}</span>
                  ) : null}
                </th>
                <td className="px-4 py-3">{a.since}</td>
                <td className="px-4 py-3">{addedBy(a)}</td>
                {/* Stays at the right edge of the screen when the table scrolls sideways. */}
                <td className="sticky right-0 bg-white px-4 py-3 text-right">
                  {a.isSuperadmin ? null : (
                    <Button type="button" variant="control" onClick={() => setRemoving(a)}>
                      {t("administrators.remove")}
                      <span className="sr-only"> {a.name}</span>
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div ref={addAreaRef} className="mt-6">
        {adding ? (
          <Form method="post" className="flex flex-wrap items-end gap-3" onSubmit={() => setAdding(false)}>
            <input type="hidden" name="intent" value="add" />
            <div className="flex flex-col gap-1">
              <label htmlFor="admin-username" className="text-sm font-semibold text-charcoal">{t("administrators.add_label")}</label>
              <input
                id="admin-username"
                name="username"
                type="text"
                autoFocus
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby="admin-username-hint"
                className="w-64 max-w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
              <span id="admin-username-hint" className="text-xs text-gray-500">{t("administrators.add_hint")}</span>
            </div>
            <Button type="submit" loading={busy}>{t("administrators.add_submit")}</Button>
            <Button type="button" variant="secondary" onClick={() => { setAdding(false); setReturnToAdd(true); }}>{t("administrators.cancel")}</Button>
          </Form>
        ) : (
          <Button type="button" onClick={() => setAdding(true)}>{t("administrators.add_button")}</Button>
        )}
      </div>

      <h2 className="mt-10 font-heading text-lg font-semibold text-charcoal">{t("administrators.record_title")}</h2>
      {record.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600">{t("administrators.record_empty")}</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#fff6ef] font-heading text-xs font-semibold text-charcoal">
              <tr>
                <th scope="col" className="px-4 py-3">{t("administrators.col_action")}</th>
                <th scope="col" className="px-4 py-3">{t("administrators.col_about")}</th>
                <th scope="col" className="px-4 py-3">{t("administrators.col_by")}</th>
                <th scope="col" className="px-4 py-3">{t("administrators.col_when")}</th>
              </tr>
            </thead>
            <tbody>
              {record.map((line) => (
                <tr key={line.id} className="border-t border-gray-200">
                  <td className="px-4 py-3">
                    {t(`administrators.actions.${line.action}`, { defaultValue: line.action })}
                    {line.outcome === "failed" ? <span className="ml-2 text-gray-500">{t("administrators.outcome_failed")}</span> : null}
                    {line.outcome === "unknown" ? <span className="ml-2 text-gray-500">{t("administrators.outcome_unknown")}</span> : null}
                  </td>
                  <td className="px-4 py-3"><RecordAbout about={line.about} meId={meId} /></td>
                  <td className="px-4 py-3"><PersonName person={line.administrator} meId={meId} /></td>
                  <td className="px-4 py-3">{line.when}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {olderBefore !== null ? (
        <p className="mt-3 text-sm">
          <Link to={`?before=${olderBefore}`} className="underline">{t("administrators.older")}</Link>
        </p>
      ) : null}

      <Dialog open={removing !== null} onClose={() => setRemoving(null)} className="max-w-md p-6">
        {removing ? (
          <Form method="post" onSubmit={() => setRemoving(null)}>
            <input type="hidden" name="intent" value="remove" />
            <input type="hidden" name="user_id" value={removing.id} />
            <h2 className="font-heading text-lg font-semibold text-charcoal">
              {removing.isYou ? t("administrators.remove_self_title") : t("administrators.remove_title", { name: removing.name })}
            </h2>
            <p className="mt-3 text-sm text-gray-700">
              {removing.isYou ? t("administrators.remove_self_body") : t("administrators.remove_body", { name: removing.name })}
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <Button type="button" variant="secondary" onClick={() => setRemoving(null)}>{t("administrators.cancel")}</Button>
              <Button type="submit">{t("administrators.remove_confirm")}</Button>
            </div>
          </Form>
        ) : null}
      </Dialog>
    </div>
  );
}
