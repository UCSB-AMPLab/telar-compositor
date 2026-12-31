/**
 * What the pages of the requests sent from telar.org have in common: a row of
 * a card, the line that says what came of a button, and the page shown when
 * the request could not be read.
 *
 * The line is a status region that is always on the page, so its text is
 * announced when it arrives, and it takes focus then, because the button that
 * was used may have left the page. An answer about a field leaves the focus to
 * the field.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { linkClass } from "~/components/features/admin/AdminList";
import type { AnsweredBy } from "~/components/features/admin/ApplicationView";

export const cardClass = "min-w-0 rounded-[0.5rem] border border-border bg-surface px-5 py-4";
export const cardTitleClass = "font-heading text-base font-semibold text-charcoal";
export const fieldClass = "w-full min-w-0 rounded-[0.375rem] border border-border-strong bg-surface px-3 py-2 text-base sm:text-sm";

export function DetailRow({ label, auto, children }: { label: string; auto?: boolean; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 py-1.5 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="text-fg-muted">{label}</dt>
      <dd dir={auto ? "auto" : undefined} className="min-w-0 whitespace-pre-wrap break-words text-charcoal [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

/** `answer` is the action's data: a new one moves the focus here, when there is text to read. */
export function AnswerLine({ answer, children }: { answer: unknown; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = children !== null;
  useEffect(() => {
    if (answer && shown) ref.current?.focus();
    // Only a new answer moves the focus; its text may change once the page has been read again.
  }, [answer]);
  return (
    <div
      ref={ref}
      role="status"
      tabIndex={-1}
      className={shown ? "mt-5 break-words rounded-lg border border-anil-deep bg-anil-pale p-3 text-sm text-charcoal" : "sr-only"}
    >
      {children}
    </div>
  );
}

/** The link that reads the request again, at the same address: its search part names an account. */
export function LookAgain({ label }: { label: string }) {
  const { pathname, search } = useLocation();
  return <Link to={`${pathname}${search}`} className={linkClass}>{label}</Link>;
}

/** What was typed, kept as text when the field it was typed in is not on the page. */
export function Typed({ text }: { text: string }) {
  const { t } = useTranslation("admin");
  if (!text) return null;
  return (
    <p className="mt-3 break-words text-sm text-charcoal">
      {t("review.service.typed")} <bdi className="[overflow-wrap:anywhere]">{text}</bdi>
    </p>
  );
}

export function useAnswerTexts() {
  const { t } = useTranslation("admin");
  const state = (value: string) => t(`review.service.state_${value}`);
  const administrator = (by: AnsweredBy) => (by.deleted ? t("lists.deleted_account") : (by.name ?? ""));
  return {
    administrator,
    /** For a change that came too late. */
    already: (value: string, by: AnsweredBy | null) =>
      by
        ? t("review.service.already_by", { name: administrator(by), state: state(value) })
        : t("review.service.already", { state: state(value) }),
    /** For a request that has its answer. */
    answered: (value: string, answer: { by: AnsweredBy | null; at: string | null } | null) => {
      if (answer?.by) {
        const who = { state: state(value), name: administrator(answer.by) };
        return answer.at ? t("review.service.answered_by", { ...who, when: answer.at }) : t("review.service.answered_by_undated", who);
      }
      return answer?.at ? t("review.service.answered_on", { state: state(value), when: answer.at }) : state(value);
    },
  };
}

export function RequestHead({ title, auto, children }: { title: string; auto?: boolean; children?: ReactNode }) {
  const { t } = useTranslation("admin");
  return (
    <>
      <Link to="/admin/review" className={`text-sm ${linkClass}`}>{t("review.title")}</Link>
      <h1 dir={auto ? "auto" : undefined} className="mt-4 break-words font-heading text-2xl font-semibold text-charcoal [overflow-wrap:anywhere]">
        {title}
      </h1>
      {children && <p className="mt-1.5 text-sm text-fg-muted">{children}</p>}
    </>
  );
}

/** In place of the request, when telar.org did not answer. */
export function NotRead() {
  const { t } = useTranslation("admin");
  return (
    <section className={`mt-5 ${cardClass}`}>
      <p className="text-sm text-charcoal">
        {t("review.service.unavailable")} <LookAgain label={t("review.service.try_again")} />
      </p>
    </section>
  );
}
