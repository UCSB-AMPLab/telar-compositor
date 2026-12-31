/**
 * This file is the System load page of the administrator area: how many people
 * are editing against what the load test showed, what was refused and what
 * failed in the last 24 hours, and what each state means.
 *
 * The figures are reread every minute while the tab is visible, from
 * `/admin/load.json`. A reading that fails or brings none leaves the last
 * figures on the page, with the time they are from.
 *
 * The figures come from the load counter, not the database. When the counter is
 * absent or fails, the page says so and still answers. When the database
 * refuses work the page can fail to open, because the administrator check in
 * front of it reads the database.
 *
 * @version v1.6.0-beta
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_admin.load";
import { AdminPage, AdminSection, AdminTable } from "~/components/features/admin/AdminList";
import { LoadPill } from "~/components/features/admin/LoadState";
import { useLoadReading } from "~/hooks/use-load-reading";
import { readLoadReading, type LoadFigures } from "~/lib/load-reading.server";
import { requireAdmin } from "~/middleware/admin.server";
import { BUSY_AT, REFUSALS_BEGAN, TESTED, type LoadState } from "../../workers/load-state";

/** The tallest column, in pixels. */
const COLUMN_AREA = 128;

export async function loader({ request, context }: Route.LoaderArgs) {
  requireAdmin(context);
  return readLoadReading(context.cloudflare.env as Env, request);
}

type Load = LoadFigures;

const STATES: LoadState[] = ["normal", "busy", "refusing"];
const CARD = "rounded-lg border border-border bg-surface p-5";
const REFRESH_BUTTON =
  "rounded-[0.375rem] border border-border bg-surface px-3 py-1.5 font-heading text-sm text-charcoal hover:bg-cream disabled:opacity-60";

function ReadingTile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className={CARD}>
      <p className="text-sm text-fg-muted">{label}</p>
      <p className="mt-1 font-heading text-3xl font-semibold text-charcoal">{value}</p>
      <p className="mt-1 text-sm text-fg-muted">{note}</p>
    </div>
  );
}

function Now({ load }: { load: Load }) {
  const { t } = useTranslation("admin");
  const share = (people: number) => `${Math.min(100, (people / TESTED) * 100)}%`;
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <LoadPill state={load.state} />
        <p className="text-charcoal">
          {t("load.editing", { count: load.editing })}{" "}
          {t("load.tested", { tested: TESTED, from: REFUSALS_BEGAN[0], to: REFUSALS_BEGAN[1] })}
        </p>
      </div>
      <div
        role="img"
        aria-label={t("load.of_tested", { editing: load.editing, tested: TESTED })}
        className="mt-3 h-3 overflow-hidden rounded bg-anil-pale"
      >
        <div className="h-full bg-anil-deep" style={{ width: share(load.editing) }} />
      </div>
      <div aria-hidden="true" className="relative mt-2 flex justify-between text-xs text-fg-muted">
        <span>0</span>
        <span className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: share(BUSY_AT) }}>
          {t("load.busy_from", { busy: BUSY_AT })}
        </span>
        <span>{TESTED}</span>
      </div>
    </section>
  );
}

function Day({ hours }: { hours: Load["hours"] }) {
  const { t, i18n } = useTranslation("admin");
  const highest = Math.max(0, ...hours.map((h) => h.editing));
  return (
    <figure className={CARD}>
      <figcaption className="font-heading text-base font-semibold text-charcoal">{t("load.chart")}</figcaption>
      <p className="mt-2 text-xs text-fg-muted">{t("load.highest", { highest: highest.toLocaleString(i18n.language) })}</p>
      <div aria-hidden="true" className="mt-2 flex items-end justify-between gap-0.5 border-b border-border-strong" style={{ height: COLUMN_AREA }}>
        {hours.map((hour, i) => (
          <div
            key={i}
            data-hour
            className="min-w-0 max-w-6 flex-1 rounded-t-[4px] bg-anil-deep"
            style={{ height: hour.editing > 0 ? Math.max(2, Math.round((hour.editing / highest) * COLUMN_AREA)) : 0 }}
          />
        ))}
      </div>
      <div aria-hidden="true" className="mt-1 flex justify-between text-xs text-fg-muted">
        <span>{t("load.day_ago")}</span>
        <span>{t("load.now")}</span>
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-fg-muted">{t("load.show_figures")}</summary>
        <table className="mt-2 w-full">
          <caption className="sr-only">{t("load.chart")}</caption>
          <thead>
            <tr className="text-left text-fg-muted">
              <th scope="col" className="py-1 pr-3 font-normal">{t("load.table_hour")}</th>
              <th scope="col" className="py-1 text-right font-normal">{t("load.table_people")}</th>
            </tr>
          </thead>
          <tbody>
            {hours.map((hour, i) => (
              <tr key={i} className="border-t border-border text-charcoal">
                <th scope="row" className="py-1 pr-3 text-left font-normal">{hour.from}</th>
                <td className="py-1 text-right">{hour.editing.toLocaleString(i18n.language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function States() {
  const { t } = useTranslation("admin");
  return (
    <AdminSection title={t("load.states")}>
      <AdminTable
        label={t("load.states")}
        columns={[{ label: t("load.states_state") }, { label: t("load.states_when") }, { label: t("load.states_do") }]}
      >
        {STATES.map((state) => (
          <tr key={state}>
            <th scope="row"><LoadPill state={state} /></th>
            <td>{t(`load.when_${state}`, { busy: BUSY_AT })}</td>
            <td>{t(`load.do_${state}`)}</td>
          </tr>
        ))}
      </AdminTable>
    </AdminSection>
  );
}

export default function AdminLoad({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
  const { t, i18n } = useTranslation("admin");
  const { load, at, failed, updating, refresh } = useLoadReading(loaderData);
  // The time is the reader's own, which the server cannot know: it is written
  // only once the page is in the browser, so the two renderings cannot differ.
  const [inBrowser, setInBrowser] = useState(false);
  useEffect(() => setInBrowser(true), []);
  const localised = (value: number) => value.toLocaleString(i18n.language);
  const timeOf = (ms: number) => new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit" }).format(ms);
  return (
    <AdminPage title={t("load.title")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-fg-muted">
        {inBrowser && at !== null && (
          <p>
            {failed
              ? t("load.update_failed", { time: timeOf(at) })
              : t("load.updated_at", { time: timeOf(at) })}
          </p>
        )}
        <button type="button" onClick={refresh} disabled={updating} className={REFRESH_BUTTON}>
          {t("load.update_now")}
        </button>
      </div>
      {load ? (
        <>
          <Now load={load} />
          <section aria-label={t("load.figures")} className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <ReadingTile label={t("load.refused")} value={localised(load.refused24h)} note={t("load.last_day")} />
            <ReadingTile label={t("load.failed")} value={localised(load.failedPublishes24h)} note={t("load.last_day")} />
            {load.saveMs === null
              ? <ReadingTile label={t("load.save_time")} value="–" note={t("load.save_none")} />
              : <ReadingTile label={t("load.save_time")} value={t("load.save_ms", { ms: localised(load.saveMs) })} note={t("load.save_note")} />}
            <ReadingTile label={t("load.today")} value={localised(load.highestToday)} note={t("load.today_note")} />
          </section>
          <Day hours={load.hours} />
        </>
      ) : (
        <p role="status" className={`${CARD} text-charcoal`}>{t("load.unavailable")}</p>
      )}
      <States />
    </AdminPage>
  );
}
