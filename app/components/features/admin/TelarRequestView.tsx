/**
 * A request for instructor access sent from telar.org, for the administrator
 * who answers it.
 *
 * What the person wrote is rendered as text. The page shows one account, the
 * one that was looked up or else the one whose username the person gave, and
 * the button that approves is part of it: what is typed in the field finds an
 * account and approves none.
 *
 * Once an account was given access for the request, the page says so to every
 * administrator: that it has access, and what became of the request. While the
 * request is not known to be closed, closing it is the only thing offered.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, type ReactNode } from "react";
import { Form, Link, useNavigation, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Button } from "~/components/ui/Button";
import { Pill, controlClass, linkClass } from "~/components/features/admin/AdminList";
import type { AnsweredBy } from "~/components/features/admin/ApplicationView";
import {
  AnswerLine, DetailRow, LookAgain, NotRead, RequestHead, cardClass, cardTitleClass, fieldClass, useAnswerTexts,
} from "~/components/features/admin/RequestParts";

export type FoundAccount = {
  userId: number;
  login: string;
  name: string | null;
  joined: string | null;
  sites: number;
  lastEdited: string | null;
  hasAccess: boolean;
  suspended: boolean;
};

export type AccountLookup = {
  /** What is in the field: what was looked up, or the username the person gave. */
  username: string;
  result: "found" | "no_account" | "ambiguous" | "no_match" | "none_given";
  account: FoundAccount | null;
  /** Whether the account is the one whose username the person gave. */
  theirs: boolean;
};

/** The account that was given access for the request, or that the address names, while it has access. */
type Approved = { userId: number; name: string };

export type TelarViewData = {
  unavailable?: undefined;
  gone?: undefined;
  status: "pending" | "contacted" | "closed";
  name: string;
  email: string;
  institution: string | null;
  github: string | null;
  course: string;
  received: string;
  /** Null when the address is not one recipient. */
  mail: string | null;
  approved: Approved | null;
  /**
   * For a closed request that was approved for an account that no longer has access: its name, null when
   * it was deleted, and the username the request gave, for the search in People. Null otherwise.
   */
  former: { name: string | null; username: string | null } | null;
  /** Null once the request is closed or an account was approved. */
  lookup: AccountLookup | null;
  /**
   * Who answered; null when it waits, or when the record does not say.
   * `closedFirst` when that was not the reader and it was before the access was given.
   */
  answer: { by: AnsweredBy; at: string | null; closedFirst: boolean } | null;
};

export type TelarPageData =
  | TelarViewData
  | { unavailable: true; gone?: undefined; approved: Approved | null }
  /** Only for an approved account: without one the page is a 404. */
  | { gone: true; unavailable?: undefined; approved: Approved };

export type TelarActionData =
  | { done: "contacted" | "closed" }
  | { error: "account_changed"; username: string }
  | { error: "not_read" | "unknown" | "gone" }
  | { error: "taken"; name: string; by: AnsweredBy }
  | { error: "already"; state: string; by: AnsweredBy | null };

const mailClass =
  "inline-flex items-center justify-center rounded-full border border-gray-200 bg-white px-6 py-2.5 font-heading text-sm font-semibold uppercase tracking-wider text-charcoal hover:bg-cream";

/** Whether anything is being sent, and the button that sent it. */
function usePressed() {
  const navigation = useNavigation();
  return {
    busy: navigation.state !== "idle",
    pressed: navigation.state === "submitting" ? navigation.formData?.get("intent") : null,
  };
}

/** What came of a button. On a page with an approved account, only `taken` is said. */
function ActionText({ answer: a }: { answer: TelarActionData }) {
  const { t } = useTranslation("admin");
  const texts = useAnswerTexts();
  if ("done" in a) return t(`review.telar.done_${a.done}`);
  switch (a.error) {
    case "account_changed":
      return t("review.telar.account_changed", { username: a.username });
    case "taken":
      return t("review.telar.taken", { administrator: texts.administrator(a.by), name: a.name });
    case "already":
      return texts.already(a.state, a.by);
    case "unknown":
      return <>{t("review.service.unknown")} <LookAgain label={t("review.service.look_again")} /></>;
    default:
      return t(`review.service.${a.error}`);
  }
}

/** That the approved account has access, and what became of the request. */
function ApprovedText({ approved, request: r, gone }: { approved: Approved; request: TelarPageData; gone: boolean }) {
  const { t } = useTranslation("admin");
  const texts = useAnswerTexts();
  const has = t("review.telar.approved", { name: approved.name });
  if (gone || r.gone) return `${has} ${t("review.service.gone")}`;
  if (r.unavailable) return `${has} ${t("review.telar.closing_unknown")}`;
  if (r.status !== "closed") return `${has} ${t("review.telar.closing_failed")}`;
  if (!r.answer?.closedFirst) return `${has} ${t("review.telar.done_closed")}`;
  return (
    <>
      {t("review.telar.closed_by_other", { administrator: texts.administrator(r.answer.by), name: approved.name })}{" "}
      <Link to={`/admin/people/${approved.userId}`} className={linkClass}>{t("review.application.open_person")}</Link>
    </>
  );
}

/** After access was taken away from the account a request was approved for: what is left to do. */
function FormerCard({ former }: { former: NonNullable<TelarViewData["former"]> }) {
  const { t } = useTranslation("admin");
  const to = former.username ? `/admin/people?q=${encodeURIComponent(former.username)}` : "/admin/people";
  return (
    <section className={`mt-5 ${cardClass}`}>
      <p className="break-words text-sm text-charcoal">
        {former.name === null ? t("review.telar.former_deleted") : t("review.telar.former", { name: former.name })}
      </p>
      <p className="mt-2 text-sm text-charcoal">{t("review.telar.former_next")}</p>
      <Link to={to} className={`mt-3 inline-block text-sm ${linkClass}`}>{t("review.telar.former_find")}</Link>
    </section>
  );
}

function RequestCard({ request: r }: { request: TelarViewData }) {
  const { t } = useTranslation("admin");
  const none = t("review.service.not_provided");
  return (
    <section className={`mt-5 ${cardClass}`}>
      <dl>
        <DetailRow label={t("review.application.name")} auto>{r.name}</DetailRow>
        <DetailRow label={t("review.application.email")} auto>{r.email}</DetailRow>
        <DetailRow label={t("review.application.institution")} auto>{r.institution ?? none}</DetailRow>
        <DetailRow label={t("review.telar.github")} auto>{r.github ?? none}</DetailRow>
        <DetailRow label={t("review.application.received")}>{t("review.telar.received", { when: r.received })}</DetailRow>
        <DetailRow label={t("review.application.plan")} auto>{r.course}</DetailRow>
      </dl>
    </section>
  );
}

function AnswerCard({ request: r }: { request: TelarViewData }) {
  const { t } = useTranslation("admin");
  const texts = useAnswerTexts();
  return (
    <section className={`mt-5 ${cardClass}`}>
      <h2 className={cardTitleClass}>{t("review.application.answer_title")}</h2>
      <p className="mt-2 break-words text-sm text-charcoal">{texts.answered(r.status, r.answer)}</p>
      {r.status === "closed" && r.mail && (
        <a href={r.mail} className={`mt-4 ${mailClass}`}>{t("review.application.write_email")}</a>
      )}
    </section>
  );
}

/** For a request whose account has access. `from` is empty when the page could not read the state. */
function CloseOnly({ from }: { from: string }) {
  const { t } = useTranslation("admin");
  const { busy, pressed } = usePressed();
  return (
    <Form method="post" className="mt-5">
      <input type="hidden" name="from" value={from} />
      <Button type="submit" name="intent" value="close" loading={pressed === "close"} disabled={busy}>
        {t("review.telar.close_request")}
      </Button>
    </Form>
  );
}

function FoundAccountCard({ account, from }: { account: FoundAccount; from: string }) {
  const { t } = useTranslation("admin");
  const { busy, pressed } = usePressed();
  return (
    <div className="mt-3 rounded-[0.375rem] border border-border px-4 py-3">
      <dl>
        <DetailRow label={t("review.telar.account")} auto>
          {account.name ? `${account.name} (@${account.login})` : `@${account.login}`}
          {account.suspended && <span className="ml-2"><Pill tone="cream">{t("access.suspended")}</Pill></span>}
        </DetailRow>
        <DetailRow label={t("review.application.joined")}>{account.joined ?? "—"}</DetailRow>
        <DetailRow label={t("review.application.sites")}>{account.sites}</DetailRow>
        <DetailRow label={t("review.application.last_edited")}>{account.lastEdited ?? "—"}</DetailRow>
        {account.hasAccess && <DetailRow label={t("person.access")}>{t("review.telar.has_access")}</DetailRow>}
      </dl>
      <Link to={`/admin/people/${account.userId}`} className={`text-sm ${linkClass}`}>{t("review.application.open_person")}</Link>
      <Form method="post" className="mt-3">
        <input type="hidden" name="from" value={from} />
        <input type="hidden" name="userId" value={account.userId} />
        <input type="hidden" name="username" value={account.login} />
        <Button type="submit" name="intent" value="approve" loading={pressed === "approve"} disabled={busy}>
          {t("review.telar.approve")}
        </Button>
      </Form>
    </div>
  );
}

function FindAccount({ lookup }: { lookup: AccountLookup }) {
  const { t } = useTranslation("admin");
  const { busy } = usePressed();
  const { result, username, theirs } = lookup;
  const refused = result === "no_account" || result === "ambiguous";
  const field = useRef<HTMLInputElement>(null);
  // The field follows the account the page shows, and stays the same element, so it keeps the focus.
  useEffect(() => {
    if (field.current) field.current.value = username;
  }, [username]);
  const text = result !== "found" ? t(`review.telar.${result}`, { username }) : theirs ? t("review.telar.suggested") : null;
  return (
    <Form method="get" className="mt-3">
      <label htmlFor="telar-username" className="block font-heading text-sm font-semibold text-charcoal">
        {t("review.telar.github")}
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          ref={field}
          id="telar-username"
          name="account"
          type="text"
          defaultValue={username}
          maxLength={200}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={refused ? true : undefined}
          aria-describedby="telar-username-result"
          className={`flex-1 ${fieldClass}`}
        />
        <button type="submit" disabled={busy} className={`shrink-0 ${controlClass}`}>{t("review.telar.find")}</button>
      </div>
      <p id="telar-username-result" aria-live="polite" className={`mt-1 break-words text-sm ${refused ? "font-semibold text-terracotta" : "text-fg-muted"}`}>
        {text}
      </p>
    </Form>
  );
}

function AccountSection({ request: r, lookup }: { request: TelarViewData; lookup: AccountLookup }) {
  const { t } = useTranslation("admin");
  const { busy, pressed } = usePressed();
  return (
    <section className={`mt-5 ${cardClass}`}>
      <h2 className={cardTitleClass}>{t("review.telar.account_title")}</h2>
      <p className="mt-2 text-sm text-charcoal">{t("review.telar.account_intro")}</p>
      <FindAccount lookup={lookup} />
      {lookup.account && <FoundAccountCard account={lookup.account} from={r.status} />}
      <div className="mt-4 flex flex-wrap gap-3">
        {r.mail && <a href={r.mail} className={mailClass}>{t("review.application.write_email")}</a>}
        <Form method="post" className="contents">
          <input type="hidden" name="from" value={r.status} />
          {r.status === "pending" && (
            <Button type="submit" name="intent" value="contacted" variant="secondary" loading={pressed === "contacted"} disabled={busy}>
              {t("review.telar.contacted")}
            </Button>
          )}
          <Button type="submit" name="intent" value="close" variant="secondary" loading={pressed === "close"} disabled={busy}>
            {t("review.telar.close")}
          </Button>
        </Form>
      </div>
      <p className="mt-3 text-sm text-fg-muted">{t("review.telar.hint")}</p>
    </section>
  );
}

/** A request that could be read; one found gone since keeps what it said and offers nothing. */
function ReadRequest({ request: r, gone }: { request: TelarViewData; gone: boolean }) {
  return (
    <>
      <RequestCard request={r} />
      {r.status !== "pending" && !gone && <AnswerCard request={r} />}
      {r.former && !gone && <FormerCard former={r.former} />}
      {r.status !== "closed" && r.approved && !gone && <CloseOnly from={r.status} />}
      {r.lookup && !gone && <AccountSection request={r} lookup={r.lookup} />}
    </>
  );
}

export function TelarRequestView({ request: r, actionData: a }: { request: TelarPageData; actionData?: TelarActionData }) {
  const { t } = useTranslation("admin");
  const gone = Boolean(r.gone) || (a !== undefined && "error" in a && a.error === "gone");
  const [address] = useSearchParams();
  const taken = a !== undefined && "error" in a && a.error === "taken";
  let line: ReactNode = null;
  if (r.approved && !taken) line = <ApprovedText approved={r.approved} request={r} gone={gone} />;
  else if (a) line = <ActionText answer={a} />;
  return (
    <div className="mx-auto max-w-6xl font-body">
      <RequestHead title={t("review.application.title")}>{t("review.telar.note")}</RequestHead>
      {/* An approval answers with an address and no data, so the account stands for the answer there, and only there. */}
      <AnswerLine answer={a ?? (address.has("approved") ? r.approved?.userId : undefined)}>{line}</AnswerLine>

      {r.approved && !taken && (
        <p className="mt-3 text-sm text-fg-muted">
          {t("review.telar.wrong_person")}{" "}
          <Link to={`/admin/people/${r.approved.userId}`} className={linkClass}>{t("review.application.open_person")}</Link>
        </p>
      )}

      {r.unavailable && <NotRead />}
      {r.unavailable && r.approved && !gone && <CloseOnly from="" />}
      {!r.unavailable && !r.gone && <ReadRequest request={r} gone={gone} />}
    </div>
  );
}
