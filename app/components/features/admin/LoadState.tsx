/**
 * The pill that names a load state, and the one line about the load that the
 * administrators' overview carries. Both take the counter's figures as props.
 *
 * @version v1.6.0-beta
 */

import { Link } from "react-router";
import { Trans, useTranslation } from "react-i18next";

import { TESTED, type LoadState, type LoadView } from "../../../../workers/load-state";

const TONE: Record<LoadState, string> = {
  normal: "bg-chilca-pale text-chilca-deep",
  busy: "bg-qolle-pale text-qolle-deep",
  refusing: "border border-terracotta-soft bg-terracotta-pale text-terracotta-deep",
};

export function LoadPill({ state, label }: { state: LoadState; label?: string }) {
  const { t } = useTranslation("admin");
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-3 py-1 font-heading text-xs font-semibold uppercase tracking-wider ${TONE[state]}`}
    >
      {label ?? t(`load.state_${state}`)}
    </span>
  );
}

/** `load` is what `readLoad` answers: null when the figures are not available. */
export function LoadLine({ load }: { load: Pick<LoadView, "state" | "editing" | "refused24h"> | null }) {
  const { t } = useTranslation("admin");
  return (
    <section
      aria-label={t("load.title")}
      className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-lg border border-border bg-surface p-5 text-sm text-charcoal"
    >
      {load ? (
        <>
          <LoadPill state={load.state} label={t(`load.line_${load.state}`)} />
          <span>
            <Trans t={t} i18nKey="load.line_editing" count={load.editing} values={{ tested: TESTED }} components={{ b: <strong /> }} />
          </span>
          <span>
            <Trans t={t} i18nKey="load.line_refused" values={{ refused: load.refused24h }} components={{ b: <strong /> }} />
          </span>
        </>
      ) : (
        <span>{t("load.unavailable")}</span>
      )}
      <Link to="/admin/load" className="text-terracotta underline hover:text-terracotta-deep sm:ml-auto">
        {t("load.title")}
      </Link>
    </section>
  );
}
