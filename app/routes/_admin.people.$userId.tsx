/**
 * This file is one person's page in the administrator area: the account, the
 * sites, what administrators changed, the four changes an administrator can
 * make to the person's access, and the suspension of the account.
 *
 * Each change says what came of it. When another administrator acted first
 * nothing is changed, and the page says who did and when. A person deleted
 * while the page was open sends the administrator back to the list, with a
 * line saying so.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, useState } from "react";
import { Form, Link, redirect, useNavigation } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.people.$userId";
import { notFound, refuseFormerAdmin, requireAdmin, requireStillAdmin } from "~/middleware/admin.server";
import { getDb } from "~/lib/db.server";
import { getLocale } from "~/i18n/i18next.server";
import { PERSON_CHANGES, accessImpact, readPerson, type AccessImpact } from "~/lib/admin-lists.server";
import { addAdministrator, listAdminActions, removeAdministrator } from "~/lib/admin-record.server";
import { giveInstructorAccess, removeInstructorAccess } from "~/lib/roles.server";
import { closeConnections, restoreAccount, suspendAccount } from "~/lib/suspension.server";
import { normalizeNote } from "~/lib/note-limit";
import { dateLabel, dayLabel } from "~/lib/admin-dates";
import { requestLinkOf, reviewPath } from "~/lib/admin-links";
import { AdminPage, AdminSection, AdminTable, Notice, linkClass } from "~/components/features/admin/AdminList";
import { KIND_LABELS, SiteAddress, SiteViewCell } from "~/components/features/admin/SiteLinks";
import { SuspensionCard } from "~/components/features/admin/SuspensionCard";
import { Button } from "~/components/ui/Button";
import { Dialog } from "~/components/ui/Dialog";

export const handle = { i18n: ["common", "admin", "team"] };

/** What each intent does, and the entries that show someone did it before. */
const CHANGES = {
  give_access: { run: giveInstructorAccess, entries: ["access_given", "application_approved"], undone: ["access_removed"] },
  remove_access: { run: removeInstructorAccess, entries: ["access_removed"], undone: ["access_given", "application_approved"] },
  make_administrator: { run: addAdministrator, entries: ["administrator_added"], undone: ["administrator_removed"] },
  remove_administrator: { run: removeAdministrator, entries: ["administrator_removed"], undone: ["administrator_added"] },
  // Its fourth value is the reason, so the action calls it apart.
  suspend_account: { run: null, entries: ["account_suspended"], undone: ["account_restored"] },
  restore_account: { run: restoreAccount, entries: ["account_restored"], undone: ["account_suspended"] },
} as const;
type Intent = keyof typeof CHANGES;

/** The id in the address, or a 404 for anything that is not one. */
function personId(param: string | undefined): number {
  if (!param || !/^[1-9]\d{0,14}$/.test(param)) throw notFound();
  return Number(param);
}

export async function loader({ request, context, params }: Route.LoaderArgs) {
  requireAdmin(context);
  const id = personId(params.userId);
  const db = getDb((context.cloudflare.env as Env).DB);
  const now = new Date();
  const [person, impact, locale] = await Promise.all([readPerson(db, id), accessImpact(db, id), getLocale(request)]);
  if (!person) throw notFound();
  const { language, suspension } = person;
  const languageName = language === "en" || language === "es"
    ? new Intl.DisplayNames(locale, { type: "language" }).of(language) ?? null
    : null;
  return {
    ...person,
    language: languageName && languageName.charAt(0).toLocaleUpperCase(locale) + languageName.slice(1),
    joined: dateLabel(person.joined, locale),
    lastEdited: dayLabel(person.lastEdited, locale, now),
    sites: person.sites.map((s) => ({
      ...s,
      lastEdited: dayLabel(s.lastEdited, locale, now),
      lastPublished: dateLabel(s.lastPublished, locale),
    })),
    changes: person.changes.map((c) => ({
      id: c.id,
      action: c.action,
      by: c.administrator.name,
      when: dateLabel(c.createdAt, locale),
      link: requestLinkOf(c),
    })),
    shown: PERSON_CHANGES,
    impact,
    suspension: suspension && {
      by: suspension.by?.name ?? null,
      byDeleted: suspension.by?.deleted ?? false,
      when: dateLabel(suspension.at, locale),
      reason: suspension.reason,
    },
  };
}

export async function action({ request, context, params }: Route.ActionArgs) {
  requireAdmin(context);
  const adminId = requireAdmin(context).id;
  const id = personId(params.userId);
  const env = context.cloudflare.env as Env;
  const db = getDb(env.DB);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "") as Intent;
  await requireStillAdmin(db, adminId);
  if (!Object.hasOwn(CHANGES, intent)) return redirect(`/admin/people/${id}`);
  const change = CHANGES[intent];

  const reason = normalizeNote(String(form.get("reason") ?? ""));
  const result = await (change.run ? change.run(db, adminId, id) : suspendAccount(db, adminId, id, reason)).catch(refuseFormerAdmin);
  if (result === "not_found") return redirect("/admin/people?gone=1");
  // Without the role, this page answers 404 to the person who gave it up.
  if (result === "ok" && intent === "remove_administrator" && id === adminId) return redirect("/start");
  // The typed reason goes back only when it was refused, to be corrected.
  if (result === "reason_required" || result === "reason_too_long") return { intent, result, by: null, when: null, reason };
  if (result === "ok" && intent === "suspend_account") context.cloudflare.ctx.waitUntil(closeConnections(env, db, id));
  if (result !== "already") return { intent, result, by: null, when: null };

  // The newest entry about this access says who acted first, unless the
  // access was changed from the command line, which leaves no entry.
  const about: readonly string[] = [...change.entries, ...change.undone];
  const [lines, locale] = await Promise.all([listAdminActions(db, { person: id }), getLocale(request)]);
  const last = lines.find((l) => about.includes(l.action));
  const known = last && (change.entries as readonly string[]).includes(last.action) ? last : null;
  return {
    intent,
    result,
    by: known?.administrator.name ?? null,
    when: known ? dateLabel(known.createdAt, locale) : null,
  };
}

const CHANGE_LABELS: Record<string, string> = {
  access_given: "person.change_access_given",
  access_removed: "person.change_access_removed",
  application_approved: "person.change_application_approved",
  application_declined: "person.change_application_declined",
  administrator_added: "person.change_administrator_added",
  administrator_removed: "person.change_administrator_removed",
  account_suspended: "person.change_account_suspended",
  account_restored: "person.change_account_restored",
};

const ROLE_LABELS: Record<string, string> = {
  convenor: "team:convenor_label",
  collaborator: "team:collaborator_label",
  instructor: "team:instructor_label",
};

const OK_LABELS: Record<Intent, string> = {
  give_access: "person.done_give_access",
  remove_access: "person.done_remove_access",
  make_administrator: "person.done_make_administrator",
  remove_administrator: "person.done_remove_administrator",
  suspend_account: "person.done_suspend_account",
  restore_account: "person.done_restore_account",
};
const ALREADY_LABELS: Record<Intent, string> = {
  give_access: "person.already_give_access",
  remove_access: "person.already_remove_access",
  make_administrator: "person.already_make_administrator",
  remove_administrator: "person.already_remove_administrator",
  suspend_account: "person.already_suspend_account",
  restore_account: "person.already_restore_account",
};
const ALREADY_BY_LABELS: Record<Intent, string> = {
  give_access: "person.already_by_give_access",
  remove_access: "person.already_by_remove_access",
  make_administrator: "person.already_by_make_administrator",
  remove_administrator: "person.already_by_remove_administrator",
  suspend_account: "person.already_by_suspend_account",
  restore_account: "person.already_by_restore_account",
};

/** A button that opens a question; the change is sent from the dialog. */
function ConfirmedChange({ intent, label, title, confirm, busy, children }: {
  intent: Intent;
  label: string;
  title: string;
  confirm: string;
  busy: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("admin");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="control" type="button" className="shrink-0" disabled={busy} onClick={() => setOpen(true)}>{label}</Button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <h2 className="font-heading text-lg font-semibold text-charcoal">{title}</h2>
        <div className="mt-3 flex flex-col gap-3 font-body text-sm text-charcoal">{children}</div>
        <Form method="post" onSubmit={() => setOpen(false)} className="mt-6 flex flex-wrap justify-end gap-3">
          <input type="hidden" name="intent" value={intent} />
          <Button variant="control" type="button" onClick={() => setOpen(false)}>{t("person.cancel")}</Button>
          <Button variant="control" type="submit" className="!border-terracotta !bg-terracotta !text-white hover:!bg-terracotta-deep">{confirm}</Button>
        </Form>
      </Dialog>
    </>
  );
}

function Impact({ impact }: { impact: AccessImpact }) {
  const { t } = useTranslation("admin");
  return (
    <>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>{t("person.impact_courses")}</dt>
        <dd className="tabular-nums">{impact.courses}</dd>
        <dt>{t("person.impact_sites")}</dt>
        <dd className="tabular-nums">{impact.studentSites}</dd>
      </dl>
      {impact.withoutOtherStaff.length > 0 && (
        <div>
          <p>{t("person.impact_alone")}</p>
          <ul className="mt-1 list-disc pl-5">
            {impact.withoutOtherStaff.map((title, i) => <li key={i}>{title || t("lists.untitled")}</li>)}
          </ul>
        </div>
      )}
    </>
  );
}

type PersonData = Route.ComponentProps["loaderData"];
type PersonAnswer = Route.ComponentProps["actionData"];

const CARD = "flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-5";
const ROW = "flex flex-wrap items-center justify-between gap-3";

/** The line that says what a change came to; null before any was sent, and for a refused reason, which its field explains. */
function noticeOf(
  t: (key: string, options?: Record<string, unknown>) => string,
  answer: PersonAnswer,
  name: string,
): string | null {
  if (!answer) return null;
  const { intent, result, by, when } = answer;
  if (result === "ok") return t(OK_LABELS[intent], { name });
  if (result === "reason_required" || result === "reason_too_long") return null;
  if (result === "superadmin") return t("person.superadmin_kept");
  if (result === "administrator") return t("person.suspend_is_administrator", { name });
  if (result === "suspended") return t("person.administrator_is_suspended", { name });
  return by && when ? t(ALREADY_BY_LABELS[intent], { by, when }) : t(ALREADY_LABELS[intent], { name });
}

function AccountCard({ person }: { person: PersonData }) {
  const { t } = useTranslation(["admin", "team"]);
  return (
    <section className={CARD}>
      <h2 className="font-heading text-lg font-semibold">{t("person.account")}</h2>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 [&_dt]:text-fg-muted">
        <dt>{t("people.col_joined")}</dt>
        <dd>{person.joined ?? t("lists.not_recorded")}</dd>
        <dt>{t("lists.last_edited")}</dt>
        <dd>{person.lastEdited ?? t("lists.never")}</dd>
        <dt>{t("person.language")}</dt>
        <dd>{person.language ?? t("person.not_chosen")}</dd>
        <dt>{t("person.email")}</dt>
        <dd className="break-all">{person.email ?? t("person.not_provided")}</dd>
      </dl>
    </section>
  );
}

function AccessCard({ person, name, busy }: { person: PersonData; name: string; busy: boolean }) {
  const { t } = useTranslation(["admin", "team"]);
  return (
    <section className={CARD}>
      <h2 className="font-heading text-lg font-semibold">{t("person.access")}</h2>
      <div className={ROW}>
        <p className="min-w-0 flex-1">
          {t("person.instructor_means")}
          <span className="block text-fg-muted">{t(person.instructor ? "person.has_access" : "person.no_access")}</span>
        </p>
        {person.instructor ? (
          <ConfirmedChange
            intent="remove_access"
            label={t("person.remove_access")}
            title={t("person.remove_access_title")}
            confirm={t("person.remove_access")}
            busy={busy}
          >
            <p>{t("person.remove_access_body", { name })}</p>
            <Impact impact={person.impact} />
          </ConfirmedChange>
        ) : (
          <Form method="post">
            <input type="hidden" name="intent" value="give_access" />
            <Button variant="control" type="submit" disabled={busy}>{t("person.give_access")}</Button>
          </Form>
        )}
      </div>
      <div className={`${ROW} border-t border-border pt-3`}>
        <p className="min-w-0 flex-1">
          {t("person.administrator_means")}
          <span className="block text-fg-muted">
            {t(person.role === "superadmin" ? "person.is_superadmin" : person.role ? "person.has_access" : "person.no_access")}
          </span>
        </p>
        {person.role === null && !person.suspension && (
          <ConfirmedChange
            intent="make_administrator"
            label={t("person.make_administrator")}
            title={t("person.make_administrator_title")}
            confirm={t("person.make_administrator")}
            busy={busy}
          >
            <p>{t("person.make_administrator_body", { name })}</p>
          </ConfirmedChange>
        )}
        {person.role === "administrator" && (
          <ConfirmedChange
            intent="remove_administrator"
            label={t("person.remove_administrator")}
            title={t("person.remove_administrator_title")}
            confirm={t("person.remove_administrator")}
            busy={busy}
          >
            <p>{t("person.remove_administrator_body", { name })}</p>
          </ConfirmedChange>
        )}
      </div>
    </section>
  );
}

function SitesSection({ sites }: { sites: PersonData["sites"] }) {
  const { t } = useTranslation(["admin", "team"]);
  return (
    <AdminSection title={t("person.sites")}>
      {sites.length === 0 ? (
        <p>{t("person.no_sites")}</p>
      ) : (
        <AdminTable
          label={t("person.sites")}
          columns={[
            { label: t("sites.col_site") },
            { label: t("sites.col_kind") },
            { label: t("person.col_role") },
            { label: t("lists.last_edited") },
            { label: t("lists.last_published") },
            { label: t("sites.view"), hidden: true },
          ]}
        >
          {sites.map((s) => (
            <tr key={s.id}>
              <th scope="row">
                <span className="block">{s.title ?? t("lists.untitled")}</span>
                <SiteAddress address={s.address} />
              </th>
              <td>{t(KIND_LABELS[s.kind])}</td>
              <td>{ROLE_LABELS[s.role] ? t(ROLE_LABELS[s.role]) : null}</td>
              <td>{s.lastEdited ?? t("lists.never")}</td>
              <td>{s.lastPublished ?? t("lists.never")}</td>
              <SiteViewCell url={s.url} published={s.published} title={s.title} />
            </tr>
          ))}
        </AdminTable>
      )}
    </AdminSection>
  );
}

function ChangesSection({ person }: { person: PersonData }) {
  const { t } = useTranslation(["admin", "team"]);
  return (
    <AdminSection title={t("person.changes")}>
      {person.changes.length === 0 ? (
        <p>{t("person.no_changes")}</p>
      ) : (
        <AdminTable
          label={t("person.changes")}
          columns={[{ label: t("person.col_change") }, { label: t("person.col_by") }, { label: t("person.col_when") }]}
        >
          {person.changes.map((c) => (
            <tr key={c.id}>
              <th scope="row">
                {t(CHANGE_LABELS[c.action] ?? "person.change_other")}
                {c.link && (
                  <Link to={reviewPath(c.link)} className={`block ${linkClass}`}>
                    {t(c.link.source === "application" ? "person.view_application" : "administrators.about_telar")}
                  </Link>
                )}
              </th>
              <td>{c.by ?? t("lists.deleted_account")}</td>
              <td>{c.when}</td>
            </tr>
          ))}
        </AdminTable>
      )}
      {person.moreChanges && <p className="mt-2">{t("person.changes_latest", { shown: person.shown })}</p>}
    </AdminSection>
  );
}

export default function AdminPerson({ loaderData: person, actionData }: Route.ComponentProps) {
  const { t } = useTranslation(["admin", "team"]);
  const busy = useNavigation().state !== "idle";
  const name = person.name ?? person.login;
  const notice = noticeOf(t, actionData, name);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  // Focus goes to the notice once an action has answered, because the button
  // or dialog that was used has left the page. Opening the page moves none.
  useEffect(() => {
    if (actionData) noticeRef.current?.focus();
  }, [actionData]);

  return (
    <div>
      <p className="mx-auto mb-4 max-w-6xl font-body text-sm">
        <Link to="/admin/people" className={linkClass}>{t("people.heading")}</Link>
      </p>
      <AdminPage title={name} note={person.name ? person.login : undefined}>
        {notice && <Notice ref={noticeRef}>{notice}</Notice>}
        <div className="grid gap-4 md:grid-cols-2">
          <AccountCard person={person} />
          <AccessCard person={person} name={name} busy={busy} />
          <SuspensionCard
            name={name}
            administrator={person.role !== null}
            suspension={person.suspension}
            answer={actionData?.intent === "suspend_account" ? actionData : null}
            busy={busy}
          />
        </div>
        <SitesSection sites={person.sites} />
        <ChangesSection person={person} />
      </AdminPage>
    </div>
  );
}
