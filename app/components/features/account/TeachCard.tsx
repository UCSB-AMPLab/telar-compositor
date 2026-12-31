/**
 * The "Teach with Telar" card on the account page: where a person learns that
 * courses exist, applies for the access to create them, and follows the
 * application.
 *
 * The card shows one of four things. Someone without access, and no waiting or
 * answered application, is invited to apply. A waiting application shows its
 * date and the address the team will reply to, with a way to read it and to
 * withdraw it. Access, however it was given, shows the way to create a
 * course. A declined application shows the note the team wrote and a way to
 * apply again. A person whose access was later removed is invited again, even
 * though their last application was approved.
 *
 * @version v1.6.0-beta
 */

import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "~/components/ui/Button";

/** What the account page knows about the person's access and last application. */
export interface TeachInfo {
  hasAccess: boolean;
  /** True when a withdrawal was refused because the team had answered first. */
  withdrawAnswered?: boolean;
  /**
   * True when access was removed after a decline: the person was given
   * access some other way in between, so the refusal is out of date.
   */
  accessRemovedAfter?: boolean;
  /** The last application, or null when there never was one. */
  application: {
    status: "waiting" | "approved" | "declined" | "withdrawn";
    note: string | null;
    email: string;
    /** The date it was sent, already formatted for the reader. */
    sentOn: string;
  } | null;
}

export type TeachStage = "invitation" | "waiting" | "approved" | "declined";

/** Which of the four faces of the card applies. */
export function teachStage(info: TeachInfo): TeachStage {
  if (info.hasAccess) return "approved";
  const status = info.application?.status;
  if (status === "waiting") return "waiting";
  if (status === "declined") return info.accessRemovedAfter ? "invitation" : "declined";
  return "invitation";
}

export function TeachCard({ info }: { info: TeachInfo }) {
  const { t } = useTranslation("account");
  const stage = teachStage(info);
  const application = info.application;

  const badge: Record<Exclude<TeachStage, "invitation">, { key: string; tone: string }> = {
    waiting: { key: "teach.badge_waiting", tone: "bg-amber-50 text-amber-800" },
    approved: { key: "teach.badge_approved", tone: "bg-green-50 text-green-800" },
    declined: { key: "teach.badge_declined", tone: "bg-cream text-charcoal" },
  };

  return (
    <section
      aria-labelledby="teach-heading"
      className={`rounded-lg border shadow-sm p-6 mt-6 ${
        stage === "invitation" ? "bg-orange-50/60 border-gray-200" : "bg-white border-gray-200"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id="teach-heading" className="text-xl font-heading font-semibold text-charcoal">
          {t("teach.heading")}
        </h2>
        {stage !== "invitation" && (
          <span
            className={`rounded-full px-3 py-1 text-xs font-heading font-semibold uppercase tracking-wider ${badge[stage].tone}`}
          >
            {t(badge[stage].key)}
          </span>
        )}
      </div>

      {info.withdrawAnswered && (
        <p role="status" className="mt-2 font-body text-sm text-amber-900">
          {t("teach.withdraw_answered")}
        </p>
      )}

      {stage === "invitation" && (
        <>
          <p className="mt-2 font-body text-sm text-charcoal">{t("teach.invitation")}</p>
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <Link to="/apply" className="no-underline">
              <Button type="button">{t("teach.apply")}</Button>
            </Link>
            <a
              href={t("teach.how_courses_url")}
              target="_blank"
              rel="noopener noreferrer"
              className="font-body text-sm text-terracotta underline"
            >
              {t("teach.how_courses_work")}
            </a>
          </div>
        </>
      )}

      {stage === "waiting" && application && (
        <>
          <p className="mt-2 font-body text-sm text-charcoal">
            {t("teach.waiting", { date: application.sentOn, email: application.email })}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link to="/apply" className="no-underline">
              <Button type="button" variant="control">
                {t("teach.view")}
              </Button>
            </Link>
            <form method="post" action="/apply">
              <input type="hidden" name="intent" value="withdraw" />
              <Button type="submit" variant="control">
                {t("teach.withdraw")}
              </Button>
            </form>
          </div>
        </>
      )}

      {stage === "approved" && (
        <>
          <p className="mt-2 font-body text-sm text-charcoal">{t("teach.approved")}</p>
          <div className="mt-4">
            <Link to="/onboarding?force=1" className="no-underline">
              <Button type="button">{t("teach.create_course")}</Button>
            </Link>
          </div>
        </>
      )}

      {stage === "declined" && (
        <>
          <p className="mt-2 font-body text-sm text-charcoal whitespace-pre-line">
            {application?.note || t("teach.declined_no_note")}
          </p>
          <div className="mt-4">
            <Link to="/apply" className="no-underline">
              <Button type="button" variant="control">
                {t("teach.apply_again")}
              </Button>
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
