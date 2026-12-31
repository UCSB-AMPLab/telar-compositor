/**
 * SuspensionCard — the part of a person's page where an administrator
 * suspends the account or restores it.
 *
 * Suspending asks first, for a reason and with what it does; the question
 * stays open while the server answers, so a refused reason is still in its
 * field. Restoring asks nothing. An administrator's account gets a line and no
 * button. The reason is shown here and on no other page.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useRef, useState } from "react";
import { Form } from "react-router";
import { useTranslation } from "react-i18next";
import { Button } from "~/components/ui/Button";
import { Dialog } from "~/components/ui/Dialog";
import { SUSPENSION_REASON_LIMIT, noteChars } from "~/lib/note-limit";

export interface SuspensionShown {
  /** Null for a deleted account, and when no administrator is named. */
  by: string | null;
  byDeleted: boolean;
  when: string | null;
  reason: string | null;
}

/** What the server answered to a suspension; a new object for each answer. */
export type SuspendAnswer = { result: string; reason?: string } | null;

interface SuspensionCardProps {
  name: string;
  administrator: boolean;
  suspension: SuspensionShown | null;
  answer: SuspendAnswer;
  busy: boolean;
}

const CARD = "flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-5";
const ROW = "flex flex-wrap items-center justify-between gap-3";
const HINT = "suspension-reason-hint";
const COUNT = "suspension-reason-count";

/** The button that opens the question, and the question. */
function Suspend({ name, answer, busy }: Pick<SuspensionCardProps, "name" | "answer" | "busy">) {
  const { t } = useTranslation("admin");
  const refused = answer?.reason !== undefined;
  const [open, setOpen] = useState(refused);
  const [typed, setTyped] = useState(answer?.reason ?? "");
  const field = useRef<HTMLTextAreaElement>(null);
  const count = noteChars(typed);
  const tooLong = count > SUSPENSION_REASON_LIMIT;
  const missing = answer?.result === "reason_required" && count === 0;

  useEffect(() => {
    if (!answer) return;
    if (refused) field.current?.focus();
    else setOpen(false);
  }, [answer, refused]);

  return (
    <>
      <Button variant="control" type="button" className="shrink-0" disabled={busy} onClick={() => setOpen(true)}>{t("person.suspend_account")}</Button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <h2 className="font-heading text-lg font-semibold text-charcoal">{t("person.suspend_title")}</h2>
        <div className="mt-3 flex flex-col gap-3 font-body text-sm text-charcoal">
          <p>{t("person.suspend_body", { name })}</p>
          <p>{t("person.suspend_keeps")}</p>
        </div>
        <Form method="post" className="mt-4 font-body text-sm text-charcoal">
          <input type="hidden" name="intent" value="suspend_account" />
          <label htmlFor="suspension-reason" className="block font-heading font-semibold">{t("person.suspend_reason")}</label>
          <textarea
            ref={field}
            id="suspension-reason"
            name="reason"
            dir="auto"
            rows={3}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-describedby={`${HINT} ${COUNT}`}
            aria-invalid={tooLong || missing ? true : undefined}
            className="mt-2 w-full rounded-[0.375rem] border border-border-strong bg-surface px-3 py-2 text-base sm:text-sm"
          />
          <p id={HINT} role={missing || tooLong ? "alert" : undefined} className={`mt-1 text-xs ${missing || tooLong ? "font-semibold text-terracotta" : "text-fg-muted"}`}>
            {tooLong
              ? t("person.suspend_reason_too_long", { max: SUSPENSION_REASON_LIMIT })
              : t(missing ? "person.suspend_reason_required" : "person.suspend_reason_hint")}
          </p>
          <p id={COUNT} className="mt-0.5 text-xs text-fg-muted">{t("person.suspend_reason_count", { count, max: SUSPENSION_REASON_LIMIT })}</p>
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <Button variant="control" type="button" onClick={() => setOpen(false)}>{t("person.cancel")}</Button>
            <Button variant="control" type="submit" disabled={busy} className="!border-terracotta !bg-terracotta !text-white hover:!bg-terracotta-deep">
              {t("person.suspend_account")}
            </Button>
          </div>
        </Form>
      </Dialog>
    </>
  );
}

function Suspended({ suspension, busy }: { suspension: SuspensionShown; busy: boolean }) {
  const { t } = useTranslation("admin");
  return (
    <>
      <div className={ROW}>
        <p className="min-w-0 flex-1 font-semibold">{t("person.is_suspended")}</p>
        <Form method="post">
          <input type="hidden" name="intent" value="restore_account" />
          <Button variant="control" type="submit" disabled={busy}>{t("person.restore_account")}</Button>
        </Form>
      </div>
      <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 [&_dt]:text-fg-muted">
        <dt>{t("person.col_by")}</dt>
        <dd>{suspension.byDeleted ? t("lists.deleted_account") : (suspension.by ?? t("lists.not_recorded"))}</dd>
        <dt>{t("person.col_when")}</dt>
        <dd>{suspension.when ?? t("lists.not_recorded")}</dd>
        <dt>{t("person.suspend_reason")}</dt>
        <dd dir="auto" className="whitespace-pre-wrap break-words">{suspension.reason ?? t("lists.not_recorded")}</dd>
      </dl>
    </>
  );
}

export function SuspensionCard({ name, administrator, suspension, answer, busy }: SuspensionCardProps) {
  const { t } = useTranslation("admin");
  return (
    <section className={CARD}>
      <h2 className="font-heading text-lg font-semibold">{t("person.suspension")}</h2>
      {suspension ? (
        <Suspended suspension={suspension} busy={busy} />
      ) : administrator ? (
        <p>{t("person.suspend_administrator")}</p>
      ) : (
        <div className={ROW}>
          <p className="min-w-0 flex-1">{t("person.suspend_means")}</p>
          <Suspend name={name} answer={answer} busy={busy} />
        </div>
      )}
    </section>
  );
}
