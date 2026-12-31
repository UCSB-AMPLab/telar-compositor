/**
 * A project sent to the showcase, for the administrator who decides whether
 * telar.org shows it: what the gallery shows, the card's picture, what is for
 * the team only, and the author's permission.
 *
 * What the author wrote is rendered as text, and the only thing the page
 * loads from an address they gave is the picture. Approve is off until the
 * author's agreement is recorded; the service refuses it as well. A project
 * that was declined or taken down can be shown again by the same rule. Each form
 * carries the state this page shows, and a decision also the date of the last
 * one, so an answer given meanwhile stands.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Form, useNavigation } from "react-router";
import { useTranslation } from "react-i18next";
import { Button } from "~/components/ui/Button";
import { Dialog } from "~/components/ui/Dialog";
import { Pill, controlClass, linkClass } from "~/components/features/admin/AdminList";
import type { AnsweredBy } from "~/components/features/admin/ApplicationView";
import {
  AnswerLine, DetailRow, LookAgain, NotRead, RequestHead, Typed, cardClass, cardTitleClass, fieldClass, useAnswerTexts,
} from "~/components/features/admin/RequestParts";

export type ShowcaseViewData = {
  unavailable?: undefined;
  status: "pending" | "approved" | "rejected";
  /** When the last decision was taken, as the service has it; null when there is none. */
  reviewedAt: string | null;
  title: string;
  url: string;
  /** The address as a link; null when it is not http or https. */
  link: string | null;
  description: string;
  context: string;
  contextDetail: string | null;
  language: string | null;
  languageOther: string | null;
  authorship: string | null;
  method: string | null;
  name: string;
  email: string;
  feedback: string | null;
  version: string | null;
  consent: "named" | "anonymous" | "contact_first" | "no";
  /** An https address, or null. */
  picture: string | null;
  /** Whether an administrator chose the picture. */
  pictureChosen: boolean;
  received: string;
  /** Null when the address is not one recipient. */
  mail: string | null;
  /** Null while it waits; `by` is null when the record does not say who answered. */
  answer: { by: AnsweredBy | null; at: string | null } | null;
};

export type ShowcaseActionData =
  | { done: "approved" | "declined" | "taken_down" | "consent" | "picture_set" | "picture_automatic" }
  | { error: "unknown" | "gone" | "no_permission" | "bad_address"; url: string }
  | { error: "already"; state: string; by: AnsweredBy | null; url: string };

/** What the forms of the page share: whether anything is being sent, and the button that sent it. */
type Sending = { busy: boolean; pressed: unknown };
type PartProps = { request: ShowcaseViewData; sending: Sending };

const agreedToShow = (r: ShowcaseViewData): boolean => r.consent === "named" || r.consent === "anonymous";
const typedAddress = (a: ShowcaseActionData | undefined): string => (a && "url" in a ? a.url : "");
const isGone = (a: ShowcaseActionData | undefined): boolean => a !== undefined && "error" in a && a.error === "gone";

/** The decision this page shows, which the service compares with the one it has. */
function DecisionShown({ request: r }: { request: ShowcaseViewData }) {
  return (
    <>
      <input type="hidden" name="from" value={r.status} />
      <input type="hidden" name="seen" value={r.reviewedAt ?? ""} />
    </>
  );
}

/** What came of a button. A refused address is said beside its field, so it has no text here. */
function useActionLine(a: ShowcaseActionData | undefined): ReactNode {
  const { t } = useTranslation("admin");
  const texts = useAnswerTexts();
  if (!a) return null;
  if ("done" in a) return t(`review.showcase.done_${a.done}`);
  switch (a.error) {
    case "unknown":
      return <>{t("review.service.unknown")} <LookAgain label={t("review.service.look_again")} /></>;
    case "already":
      return texts.already(a.state, a.by);
    case "gone":
      return t("review.service.gone");
    case "no_permission":
      return t("review.showcase.no_permission");
    default:
      return null;
  }
}

function PictureForm({
  field,
  typed,
  bad,
  sending: { busy, pressed },
  onCancel,
}: {
  field: RefObject<HTMLInputElement | null>;
  typed: string;
  bad: boolean;
  sending: Sending;
  onCancel: () => void;
}) {
  const { t } = useTranslation("admin");
  return (
    <Form method="post" className="mt-3">
      <label htmlFor="showcase-picture" className="block font-heading text-sm font-semibold text-charcoal">
        {t("review.showcase.picture_label")}
      </label>
      <input
        ref={field}
        id="showcase-picture"
        name="url"
        type="text"
        inputMode="url"
        defaultValue={typed}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={bad ? true : undefined}
        aria-describedby="showcase-picture-hint"
        className={`mt-1 ${fieldClass}`}
      />
      <p id="showcase-picture-hint" className={`mt-1 text-sm ${bad ? "font-semibold text-terracotta" : "text-fg-muted"}`}>
        {t(bad ? "review.showcase.bad_address" : "review.showcase.picture_hint")}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="control" name="intent" value="picture_set" loading={pressed === "picture_set"} disabled={busy}>
          {t("review.showcase.picture_save")}
        </Button>
        <Button type="button" variant="control" onClick={onCancel}>{t("review.showcase.cancel")}</Button>
      </div>
    </Form>
  );
}

function PictureControls({ answer: a, sending }: { answer: ShowcaseActionData | undefined; sending: Sending }) {
  const { t } = useTranslation("admin");
  const typed = typedAddress(a);
  const bad = a && "error" in a && a.error === "bad_address" ? a : null;
  const [choosing, setChoosing] = useState(typed !== "");
  const field = useRef<HTMLInputElement>(null);
  const buttons = useRef<HTMLDivElement>(null);

  // The field stays open, with what was typed, until the address is taken.
  useEffect(() => {
    if (a && "done" in a && (a.done === "picture_set" || a.done === "picture_automatic")) setChoosing(false);
    if (bad) field.current?.focus();
  }, [a, bad]);

  const choose = () => {
    setChoosing(true);
    requestAnimationFrame(() => field.current?.focus());
  };
  const cancel = () => {
    setChoosing(false);
    requestAnimationFrame(() => buttons.current?.querySelector("button")?.focus());
  };
  return (
    <>
      <div ref={buttons} className="mt-3 flex flex-wrap gap-2">
        {!choosing && (
          <Button type="button" variant="control" disabled={sending.busy} onClick={choose}>{t("review.showcase.choose_picture")}</Button>
        )}
        <Form method="post">
          <Button
            type="submit"
            variant="control"
            name="intent"
            value="picture_automatic"
            loading={sending.pressed === "picture_automatic"}
            disabled={sending.busy}
          >
            {t("review.showcase.use_automatic")}
          </Button>
        </Form>
      </div>
      {choosing && <PictureForm field={field} typed={typed} bad={bad !== null} sending={sending} onCancel={cancel} />}
    </>
  );
}

function PictureCard({ request: r, sending, answer }: PartProps & { answer: ShowcaseActionData | undefined }) {
  const { t } = useTranslation("admin");
  return (
    <section className={cardClass}>
      <h2 className={cardTitleClass}>{t("review.showcase.picture_title")}</h2>
      {r.picture ? (
        <>
          <img
            src={r.picture}
            alt=""
            referrerPolicy="no-referrer"
            className="mt-3 aspect-[5/3] w-full rounded-[0.375rem] bg-cream object-cover"
          />
          <p className="mt-2 text-sm text-fg-muted">
            {t(r.pictureChosen ? "review.showcase.picture_chosen" : "review.showcase.picture_automatic")}
          </p>
        </>
      ) : (
        <p className="mt-3 rounded-[0.375rem] bg-cream px-4 py-10 text-center text-sm text-fg-muted">{t("review.showcase.picture_none")}</p>
      )}
      {r.status !== "rejected" && <PictureControls answer={answer} sending={sending} />}
    </section>
  );
}

function ShownCard({ request: r }: { request: ShowcaseViewData }) {
  const { t } = useTranslation("admin");
  const none = t("review.service.not_provided");
  const language = r.language ? t(`review.showcase.language_${r.language}`) : none;
  return (
    <section className={`self-start ${cardClass}`}>
      <h2 className={cardTitleClass}>{t("review.showcase.shown_title")}</h2>
      <dl className="mt-1">
        <DetailRow label={t("review.showcase.address")} auto>
          {r.link ? <a href={r.link} target="_blank" rel="noopener noreferrer" className={linkClass}>{r.url}</a> : r.url}
        </DetailRow>
        <DetailRow label={t("review.showcase.description")} auto>{r.description}</DetailRow>
        <DetailRow label={t("review.showcase.context")}>{t(`review.showcase.context_${r.context}`)}</DetailRow>
        <DetailRow label={t("review.showcase.language")} auto>
          {r.language === "other" && r.languageOther ? r.languageOther : language}
        </DetailRow>
        <DetailRow label={t("review.showcase.authorship")}>{r.authorship ? t(`review.showcase.authorship_${r.authorship}`) : none}</DetailRow>
        <DetailRow label={t("review.showcase.name")} auto>
          {r.name}
          <span dir="ltr" className="block text-fg-muted">{t("review.showcase.name_note")}</span>
        </DetailRow>
      </dl>
    </section>
  );
}

function TeamCard({ request: r }: { request: ShowcaseViewData }) {
  const { t } = useTranslation("admin");
  const none = t("review.service.not_provided");
  return (
    <section className={`mt-5 ${cardClass}`}>
      <h2 className={cardTitleClass}>{t("review.showcase.team_title")}</h2>
      <dl className="mt-1">
        <DetailRow label={t("review.showcase.email")} auto>{r.email}</DetailRow>
        <DetailRow label={t("review.showcase.course")} auto>{r.contextDetail ?? none}</DetailRow>
        <DetailRow label={t("review.showcase.method")}>{r.method ? t(`review.showcase.method_${r.method}`) : none}</DetailRow>
        <DetailRow label={t("review.showcase.version")} auto>
          {r.version ? t("review.showcase.version_read", { version: r.version }) : t("review.showcase.version_none")}
        </DetailRow>
        <DetailRow label={t("review.showcase.feedback")} auto>{r.feedback ?? none}</DetailRow>
      </dl>
    </section>
  );
}

function PermissionCard({ request: r, sending: { busy, pressed }, gone }: PartProps & { gone: boolean }) {
  const { t } = useTranslation("admin");
  const agreed = agreedToShow(r);
  // The service takes the author's answer until the project is approved.
  const asking = !gone && r.status !== "approved";
  return (
    <section className="mt-5 min-w-0 rounded-[0.5rem] border border-border bg-cream px-5 py-4">
      <h2 className={`flex flex-wrap items-center gap-2 ${cardTitleClass}`}>
        {t("review.showcase.permission_title")} <Pill>{t(`review.showcase.consent_${r.consent}`)}</Pill>
      </h2>
      <p id="showcase-permission" className="mt-2 text-sm text-charcoal">
        {/* What to do next is for a project whose answer can still be recorded. */}
        {asking || agreed ? t(`review.showcase.permission_${r.consent}`) : t(`review.showcase.consent_${r.consent}`)}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {r.mail && <a href={r.mail} className={controlClass}>{t("review.showcase.write_email")}</a>}
        {asking && (
          <Form method="post" className="contents">
            <input type="hidden" name="from" value={r.consent} />
            {(["named", "anonymous"] as const).filter((c) => c !== r.consent).map((c) => (
              <Button key={c} type="submit" variant="control" name="intent" value={`consent_${c}`} loading={pressed === `consent_${c}`} disabled={busy}>
                {t(`review.showcase.agreed_${c}`)}
              </Button>
            ))}
          </Form>
        )}
      </div>
    </section>
  );
}

/** The two answers, for a project that waits. */
function DecisionForm({ request: r, sending: { busy, pressed } }: PartProps) {
  const { t } = useTranslation("admin");
  const agreed = agreedToShow(r);
  return (
    <Form method="post" className="mt-5 flex flex-wrap items-center gap-3">
      <DecisionShown request={r} />
      <Button
        type="submit"
        name="intent"
        value="approve"
        loading={pressed === "approve"}
        disabled={busy || !agreed}
        aria-describedby={agreed ? undefined : "showcase-permission"}
      >
        {t("review.showcase.approve")}
      </Button>
      <Button type="submit" name="intent" value="decline" variant="secondary" loading={pressed === "decline"} disabled={busy}>
        {t("review.showcase.decline")}
      </Button>
      <p className="min-w-0 flex-[1_1_16rem] text-sm text-fg-muted">{t("review.showcase.hint")}</p>
    </Form>
  );
}

/** Takes an approved project down, after a question. */
function TakeDown({ request: r, sending: { busy, pressed } }: PartProps) {
  const { t } = useTranslation("admin");
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" className="mt-4" disabled={busy} loading={pressed === "decline"} onClick={() => setAsking(true)}>
        {t("review.showcase.take_down")}
      </Button>
      <Dialog open={asking} onClose={() => setAsking(false)} className="max-w-md p-6">
        <h2 className="font-heading text-lg font-semibold text-charcoal">{t("review.showcase.take_down_title")}</h2>
        <p className="mt-3 text-sm text-charcoal">{t("review.showcase.take_down_body")}</p>
        <Form method="post" onSubmit={() => setAsking(false)} className="mt-6 flex flex-wrap justify-end gap-3">
          <input type="hidden" name="intent" value="decline" />
          <DecisionShown request={r} />
          <Button type="button" variant="control" onClick={() => setAsking(false)}>{t("review.showcase.cancel")}</Button>
          <Button type="submit" variant="control">{t("review.showcase.take_down")}</Button>
        </Form>
      </Dialog>
    </>
  );
}

/** The answer a project has, with the button that reverses it. */
function AnsweredCard({ request: r, sending }: PartProps) {
  const { t } = useTranslation("admin");
  const texts = useAnswerTexts();
  return (
    <section className={`mt-5 ${cardClass}`}>
      <h2 className={cardTitleClass}>{t("review.application.answer_title")}</h2>
      <p className="mt-2 break-words text-sm text-charcoal">{texts.answered(r.status, r.answer)}</p>
      {r.status === "approved" && <TakeDown request={r} sending={sending} />}
      {r.status === "rejected" && agreedToShow(r) && (
        <Form method="post" className="mt-4">
          <DecisionShown request={r} />
          <Button type="submit" variant="secondary" name="intent" value="approve" loading={sending.pressed === "approve"} disabled={sending.busy}>
            {t("review.showcase.show_again")}
          </Button>
        </Form>
      )}
    </section>
  );
}

function Project({ request: r, sending, answer }: PartProps & { answer: ShowcaseActionData | undefined }) {
  const { t } = useTranslation("admin");
  const gone = isGone(answer);
  const Decision = r.status === "pending" ? DecisionForm : AnsweredCard;
  return (
    <>
      <RequestHead title={r.title} auto>{t("review.showcase.note", { when: r.received })}</RequestHead>
      <AnswerLine answer={answer}>{useActionLine(answer)}</AnswerLine>
      {(gone || r.status === "rejected") && <Typed text={typedAddress(answer)} />}

      <div className="mt-5 grid gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <ShownCard request={r} />
        <PictureCard request={r} answer={answer} sending={{ ...sending, busy: sending.busy || gone }} />
      </div>
      <TeamCard request={r} />
      <PermissionCard request={r} sending={sending} gone={gone} />
      {!gone && <Decision request={r} sending={sending} />}
    </>
  );
}

function UnreadProject({ answer }: { answer: ShowcaseActionData | undefined }) {
  const { t } = useTranslation("admin");
  return (
    <>
      <RequestHead title={t("review.showcase.title")} />
      <AnswerLine answer={answer}>{useActionLine(answer)}</AnswerLine>
      <Typed text={typedAddress(answer)} />
      <NotRead />
    </>
  );
}

export function ShowcaseView({
  request: r,
  actionData,
}: {
  request: ShowcaseViewData | { unavailable: true };
  actionData?: ShowcaseActionData;
}) {
  const navigation = useNavigation();
  const sending = {
    busy: navigation.state !== "idle",
    pressed: navigation.state === "submitting" ? navigation.formData?.get("intent") : null,
  };
  return (
    <div className="mx-auto max-w-6xl font-body">
      {r.unavailable ? <UnreadProject answer={actionData} /> : <Project request={r} sending={sending} answer={actionData} />}
    </div>
  );
}
