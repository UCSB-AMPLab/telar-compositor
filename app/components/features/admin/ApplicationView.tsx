/**
 * One instructor application, for the administrator who answers it.
 *
 * Everything the applicant wrote is rendered as text and nothing is read as
 * markup, so a plan that contains tags shows the tags; each text carries
 * `dir="auto"`, so one written right to left reads right to left. While the
 * application waits, the page has the note field and the Approve and Decline
 * buttons; once it is answered or withdrawn, it shows who answered, when, and
 * the note. A mark beside the name says when the applicant's account is
 * suspended; the application can be answered all the same. When an answer
 * finds the application already answered, or gone, the note the administrator
 * typed stays on the page as text that can be copied. The mail link is a plain
 * `mailto:` link to the reply address, made by the page's loader; the
 * Compositor sends no email.
 *
 * The buttons leave the page once an answer is given, so focus moves to what
 * the answer said: the note field when the note was refused, the sentence that
 * says who answered when the answer was taken, and the message when another
 * administrator answered first or the application was gone. A submission that
 * has finished is told apart from a page opened later by the navigation state,
 * so opening an application that was answered earlier moves no focus.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, useState } from "react";
import { Form, Link, useNavigation } from "react-router";
import { useTranslation } from "react-i18next";
import { Pill } from "~/components/features/admin/AdminList";
import { Button } from "~/components/ui/Button";
import { NOTE_LIMIT, noteChars } from "~/lib/note-limit";

/** The administrator who answered: named, or marked as a deleted account. */
export type AnsweredBy = { name: string | null; deleted: boolean };

export type DecisionView = {
  status: "approved" | "declined" | "withdrawn";
  /** Null when the applicant withdrew it. */
  by: AnsweredBy | null;
  at: string | null;
  note: string | null;
};

export type ApplicationViewData = {
  status: "waiting" | "approved" | "declined" | "withdrawn";
  name: string;
  email: string;
  institution: string | null;
  starts: string | null;
  plan: string;
  received: string;
  /** A link that opens the mail program; null when the address is not one recipient. */
  mail: string | null;
  account: {
    userId: number;
    login: string;
    joined: string | null;
    sites: number;
    lastEdited: string | null;
    suspended: boolean;
  };
  decision: DecisionView | null;
};

export type ApplicationActionData =
  | { error: "note_required" | "note_too_long"; note: string }
  | { error: "already"; decision: DecisionView; note: string }
  | { error: "gone"; note: string }
  | undefined;

function Row({ label, auto, children }: { label: string; auto?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-1 py-1.5 text-sm sm:grid-cols-[10rem_1fr]">
      <dt className="text-gray-600">{label}</dt>
      <dd dir={auto ? "auto" : undefined} className="min-w-0 break-words text-charcoal">
        {children}
      </dd>
    </div>
  );
}

const alertClass = "mt-5 break-words rounded-[0.375rem] border border-gray-200 bg-white px-4 py-3 text-sm text-charcoal";
const mailClass =
  "inline-flex items-center justify-center rounded-full border border-gray-200 bg-white px-6 py-2.5 font-heading text-sm font-semibold uppercase tracking-wider text-charcoal hover:bg-cream";

type Translate = ReturnType<typeof useTranslation>["t"];

/** Counts the submissions that have finished since the page was opened; 0 until one has. */
function useFinishedAnswers() {
  const state = useNavigation().state;
  const sent = useRef(false);
  const [finished, setFinished] = useState(0);
  useEffect(() => {
    if (state === "submitting") sent.current = true;
    else if (state === "idle" && sent.current) {
      sent.current = false;
      setFinished((n) => n + 1);
    }
  }, [state]);
  return finished;
}

/** A ref whose element takes focus each time `token` changes after the first count. */
function useFocusOnAnswer<T extends HTMLElement>(token: number) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (token > 0) ref.current?.focus();
  }, [token]);
  return ref;
}

/** The administrator's name, or the mark for a deleted account. */
function personName(t: Translate, by: AnsweredBy) {
  return by.deleted ? t("lists.deleted_account") : (by.name ?? "");
}

function Applicant({ a }: { a: ApplicationViewData }) {
  const { t } = useTranslation("admin");
  return (
    <section className="min-w-0 rounded-[0.5rem] border border-gray-200 bg-white px-5 py-3">
      <dl>
        <Row label={t("review.application.name")} auto>
          {a.name}
          {a.account.suspended && <span className="ml-2"><Pill tone="cream">{t("access.suspended")}</Pill></span>}
        </Row>
        <Row label={t("review.application.email")} auto>{a.email}</Row>
        <Row label={t("review.application.institution")} auto>{a.institution ?? "—"}</Row>
        <Row label={t("review.application.starts")} auto>{a.starts ?? "—"}</Row>
        <Row label={t("review.application.received")}>
          {t("review.application.received_in_compositor", { when: a.received })}
        </Row>
        <Row label={t("review.application.plan")} auto>
          <span className="whitespace-pre-wrap">{a.plan}</span>
        </Row>
      </dl>
    </section>
  );
}

function AccountCard({ account }: { account: ApplicationViewData["account"] }) {
  const { t } = useTranslation("admin");
  return (
    <section className="min-w-0 self-start rounded-[0.5rem] border border-gray-200 bg-white px-5 py-3">
      <h2 className="font-heading font-semibold text-base text-charcoal">{t("review.application.account_title")}</h2>
      <dl className="mt-1">
        <Row label={t("review.application.github")}>{account.login}</Row>
        <Row label={t("review.application.joined")}>{account.joined ?? "—"}</Row>
        <Row label={t("review.application.sites")}>{account.sites}</Row>
        <Row label={t("review.application.last_edited")}>{account.lastEdited ?? "—"}</Row>
      </dl>
      <Link to={`/admin/people/${account.userId}`} className="mt-2 inline-block text-sm text-terracotta underline">
        {t("review.application.open_person")}
      </Link>
    </section>
  );
}

/** What an answer that came too late, or found the application gone, says. */
function Refusals({ actionData, finished }: { actionData: ApplicationActionData; finished: number }) {
  const { t } = useTranslation("admin");
  const first = useFocusOnAnswer<HTMLParagraphElement>(finished);
  const gone = actionData?.error === "gone";
  const kept = actionData && "note" in actionData ? actionData.note : "";
  return (
    <>
      {actionData?.error === "already" && (
        <p ref={first} role="alert" tabIndex={-1} className={alertClass}>
          {actionData.decision.by
            ? t("review.application.already_by", {
                name: personName(t, actionData.decision.by),
                decision: t(`review.application.decision_${actionData.decision.status}`),
              })
            : t("review.application.already_withdrawn")}
        </p>
      )}
      {gone && (
        <p ref={first} role="alert" tabIndex={-1} className={alertClass}>
          {t("review.application.gone")}{" "}
          <Link to="/admin/review" className="text-terracotta underline">
            {t("review.application.back")}
          </Link>
        </p>
      )}
      {(actionData?.error === "already" || gone) && kept && (
        <section className={alertClass}>
          <h2 className="font-heading font-semibold text-sm">{t("review.application.your_note")}</h2>
          <p dir="auto" className="mt-1 whitespace-pre-wrap break-words">{kept}</p>
        </section>
      )}
    </>
  );
}

/** The line under the note field: the limit, or what is wrong with the note. */
function NoteHint({ tooLong, actionData }: { tooLong: boolean; actionData: ApplicationActionData }) {
  const { t } = useTranslation("admin");
  const required = actionData?.error === "note_required";
  const text = tooLong
    ? t("review.application.note_too_long", { max: NOTE_LIMIT })
    : required
      ? t("review.application.note_required")
      : t("review.application.note_hint");
  const error = tooLong || required;
  return (
    <p id="application-note-hint" className={`mt-1 break-words text-xs ${error ? "text-terracotta font-semibold" : "text-gray-600"}`}>
      {text}
    </p>
  );
}

function AnswerForm({ a, actionData }: { a: ApplicationViewData; actionData: ApplicationActionData }) {
  const { t } = useTranslation("admin");
  const navigation = useNavigation();
  const sending = navigation.state === "submitting";
  const pressed = sending ? String(navigation.formData?.get("intent") ?? "") : "";
  const kept = actionData && "note" in actionData ? actionData.note : "";
  const [typed, setTyped] = useState(actionData?.error === "note_required" || actionData?.error === "note_too_long" ? kept : "");
  const count = noteChars(typed);
  const tooLong = count > NOTE_LIMIT || actionData?.error === "note_too_long";
  const noteError = tooLong || actionData?.error === "note_required";
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (noteError && actionData) field.current?.focus();
    // A refusal that arrives moves the focus; typing past the limit does not.
  }, [actionData]);
  return (
    <Form method="post" className="mt-5 rounded-[0.5rem] border border-gray-200 bg-white px-5 py-4">
      <label htmlFor="application-note" className="block font-heading font-semibold text-sm text-charcoal">
        {t("review.application.note_label")}
      </label>
      <textarea
        ref={field}
        id="application-note"
        name="note"
        dir="auto"
        rows={4}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        aria-describedby="application-note-hint application-note-count"
        aria-invalid={noteError ? true : undefined}
        className="mt-2 w-full rounded-[0.375rem] border border-gray-300 px-3 py-2 text-sm"
      />
      <NoteHint tooLong={tooLong} actionData={actionData} />
      <p id="application-note-count" className="mt-0.5 text-xs text-gray-600">
        {t("review.application.note_count", { count, max: NOTE_LIMIT })}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button type="submit" name="intent" value="approve" loading={pressed === "approve"} disabled={sending}>
          {t("review.application.approve")}
        </Button>
        <Button type="submit" name="intent" value="decline" variant="secondary" loading={pressed === "decline"} disabled={sending}>
          {t("review.application.decline")}
        </Button>
        {a.mail && (
          <a href={a.mail} className={mailClass}>
            {t("review.application.write_email")}
          </a>
        )}
      </div>
      <p className="mt-3 text-xs text-gray-600">{t("review.application.approve_hint")}</p>
    </Form>
  );
}

function DecisionCard({ decision, name, mail, finished }: { decision: DecisionView; name: string; mail: string | null; finished: number }) {
  const { t } = useTranslation("admin");
  const said = useFocusOnAnswer<HTMLParagraphElement>(finished);
  const line =
    decision.status === "withdrawn"
      ? t("review.application.withdrawn")
      : t("review.application.answered_by", {
          decision: t(`review.application.decision_${decision.status}`),
          name: decision.by ? personName(t, decision.by) : "",
          when: decision.at ?? "",
        });
  return (
    <section className="mt-5 rounded-[0.5rem] border border-gray-200 bg-white px-5 py-4">
      <h2 className="font-heading font-semibold text-base text-charcoal">{t("review.application.answer_title")}</h2>
      <p ref={said} role="status" tabIndex={-1} className="mt-2 break-words text-sm text-charcoal">{line}</p>
      {decision.note && (
        <>
          <h3 className="mt-3 font-heading font-semibold text-sm text-charcoal">{t("review.application.note_given")}</h3>
          <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-sm text-charcoal">{decision.note}</p>
        </>
      )}
      {(mail || decision.status !== "withdrawn") && (
        <div className="mt-4">
          {decision.status !== "withdrawn" && (
            <p dir="auto" className="mb-2 text-sm text-charcoal">{t("review.application.not_told", { name })}</p>
          )}
          {mail && (
            <>
              <a href={mail} className={mailClass}>
                {t("review.application.write_email")}
              </a>
              <p className="mt-2 text-xs text-gray-600">{t("review.application.mail_hint")}</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function ApplicationView({
  application: a,
  actionData,
}: {
  application: ApplicationViewData;
  actionData?: ApplicationActionData;
}) {
  const { t } = useTranslation("admin");
  const gone = actionData?.error === "gone";
  const showForm = a.status === "waiting" && !gone;
  const finished = useFinishedAnswers();
  // A refused or late answer is said by its own message; only an answer that was taken moves focus to the card.
  const taken = actionData ? 0 : finished;

  return (
    <div className="max-w-6xl mx-auto">
      <Link to="/admin/review" className="text-sm text-terracotta underline">
        {t("review.application.back")}
      </Link>
      <h1 className="mt-4 font-heading font-semibold text-2xl text-charcoal">{t("review.application.title")}</h1>

      <div className="mt-5 grid gap-5 md:grid-cols-[1fr_20rem]">
        <Applicant a={a} />
        <AccountCard account={a.account} />
      </div>

      <Refusals actionData={actionData} finished={finished} />

      {showForm ? (
        <AnswerForm a={a} actionData={actionData} />
      ) : (
        a.decision && !gone && <DecisionCard decision={a.decision} name={a.name} mail={a.mail} finished={taken} />
      )}
    </div>
  );
}
