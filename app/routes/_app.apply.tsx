/**
 * This file is the /apply route: where a person applies for instructor
 * access, reads the application they sent, and withdraws it.
 *
 * Someone who already has access is sent back to their account, where the
 * card says so. Someone with a waiting application sees it read-only, because
 * there is one waiting application per person and a second form would only be
 * refused. Everyone else gets the form.
 *
 * The email in the form is filled in only from what the Compositor already
 * holds for the person, which is the address on their GitHub account. A
 * validation error returns what was typed, so nothing has to be entered
 * again. If two tabs submit at once, the second is answered with the waiting
 * application and a sentence saying so, not an error page.
 *
 * The team is told about a new application after the answer is sent, so a
 * slow or failing Slack never holds the page or changes the result.
 *
 * @version v1.6.0-beta
 */

import { useEffect } from "react";
import { Form, Link, redirect, useNavigation } from "react-router";
import { useTranslation } from "react-i18next";
import type { Route } from "./+types/_app.apply";
import { userContext } from "~/middleware/auth.server";
import { getLocale } from "~/i18n/i18next.server";
import { getDb } from "~/lib/db.server";
import { mayCreateCourses } from "~/lib/course-gate.server";
import {
  announceApplication,
  latestApplication,
  submitApplication,
  withdrawApplication,
  type ApplicationErrors,
  type FieldName,
} from "~/lib/applications.server";
import { LIMITS } from "~/lib/application-limits";
import { Button } from "~/components/ui/Button";

export const handle = { i18n: ["common", "account"] };

const FIELDS = ["name", "email", "institution", "plan", "starts"] as const;

type Values = Record<(typeof FIELDS)[number], string>;

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = context.get(userContext);
  if (!user) throw new Response("Unauthorized", { status: 401 });
  if (mayCreateCourses(user)) throw redirect("/account");

  const env = context.cloudflare.env as Env;
  const db = getDb(env.DB);
  const latest = await latestApplication(db, user.id);
  const locale = await getLocale(request);

  if (latest?.status === "waiting") {
    return {
      mode: "view" as const,
      login: user.github_login,
      application: {
        name: latest.name,
        email: latest.email,
        institution: latest.institution,
        plan: latest.plan,
        starts: latest.starts,
        sentOn: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(
          new Date(latest.created_at),
        ),
      },
    };
  }
  return {
    mode: "form" as const,
    login: user.github_login,
    // Only what the Compositor already holds for the person.
    defaults: { name: user.github_name ?? "", email: user.github_email ?? "" },
  };
}

/** Tells the team's channel about an application, without holding the person's answer for it. */
function announceLater(cloudflare: unknown, application: Parameters<typeof announceApplication>[1]): void {
  const { env, ctx } = cloudflare as { env: Env; ctx?: { waitUntil(work: Promise<unknown>): void } };
  const notice = announceApplication(env, application);
  ctx?.waitUntil(notice);
}

export async function action({ request, context }: Route.ActionArgs) {
  const user = context.get(userContext);
  if (!user) throw new Response("Unauthorized", { status: 401 });
  const env = context.cloudflare.env as Env;
  const db = getDb(env.DB);
  const form = await request.formData();

  if (form.get("intent") === "withdraw") {
    // A withdrawal that finds the application already answered, because the
    // page was left open, says so on the account page.
    if (!(await withdrawApplication(db, user.id))) {
      const last = await latestApplication(db, user.id);
      if (last?.status === "approved" || last?.status === "declined") {
        return redirect("/account?notice=withdraw_answered");
      }
    }
    return redirect("/account");
  }

  const values = Object.fromEntries(
    FIELDS.map((f) => [f, String(form.get(f) ?? "")]),
  ) as Values;
  const language = (await getLocale(request)) === "es" ? "es" : "en";
  const outcome = await submitApplication(db, user.id, { ...values, language });

  if (outcome.ok) {
    // Withdrawing and applying again sends nothing more to the team's channel.
    if (!outcome.repeat) {
      announceLater(context.cloudflare, { id: outcome.id, name: values.name, institution: values.institution });
    }
    return redirect("/account");
  }
  if ("errors" in outcome) {
    return { errors: outcome.errors, values, reason: null };
  }
  if (outcome.reason === "has_access") return redirect("/account");
  return { errors: {} as ApplicationErrors, values, reason: "already_waiting" as const };
}

const inputClass =
  "mt-1 block w-full rounded-control border border-gray-300 px-3 py-2 font-body text-base text-charcoal";

export default function ApplyPage({ loaderData, actionData }: Route.ComponentProps) {
  const { t } = useTranslation("account");
  const navigation = useNavigation();
  const sending = navigation.state === "submitting";

  return (
    <div className="max-w-2xl mx-auto px-6 pt-8 pb-12">
      <h1 className="text-2xl font-heading font-semibold text-charcoal">{t("apply.title")}</h1>
      <p className="mt-1 font-body text-sm text-gray-600">
        {t("apply.intro", { login: loaderData.login })}
      </p>

      {actionData?.reason === "already_waiting" && (
        <p role="status" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 font-body text-sm text-amber-900">
          {t("apply.already_waiting")}
        </p>
      )}

      {loaderData.mode === "view" ? (
        <WaitingView application={loaderData.application} />
      ) : (
        <ApplicationForm
          defaults={loaderData.defaults}
          values={actionData?.values}
          errors={actionData?.errors ?? {}}
          sending={sending}
        />
      )}
    </div>
  );
}

function ApplicationForm({
  defaults,
  values,
  errors,
  sending,
}: {
  defaults: { name: string; email: string };
  values?: Values;
  errors: ApplicationErrors;
  sending: boolean;
}) {
  const { t } = useTranslation("account");
  // What was typed wins over what the account holds, so that a refused
  // submission comes back as it was sent.
  const shown: Values = values ?? {
    name: defaults.name,
    email: defaults.email,
    institution: "",
    plan: "",
    starts: "",
  };
  const hasErrors = Object.keys(errors).length > 0;

  // A refused submission puts the cursor on the first field to correct.
  useEffect(() => {
    const first = FIELDS.find((f) => errors[f]);
    if (first) document.getElementById(`apply-${first}`)?.focus();
  }, [errors]);

  const hint: Partial<Record<FieldName, string>> = {
    email: t("apply.email_hint"),
    plan: t("apply.plan_hint"),
  };
  const required: FieldName[] = ["name", "email", "plan"];

  function errorText(field: FieldName): string | null {
    const code = errors[field];
    if (!code) return null;
    return code === "required"
      ? t("apply.error_required")
      : code === "invalid"
        ? t("apply.error_invalid_email")
        : t("apply.error_too_long", { max: LIMITS[field] });
  }

  /** One field: the label alone is the name; the hint and the error are tied by description, once each. */
  function fieldRow(name: FieldName, label: string, control: "input" | "textarea", type = "text", autoComplete?: string) {
    const id = `apply-${name}`;
    const error = errorText(name);
    const described = [hint[name] ? `${id}-hint` : null, error ? `${id}-error` : null]
      .filter(Boolean)
      .join(" ");
    const props = {
      id,
      name,
      defaultValue: shown[name],
      className: inputClass,
      "aria-required": required.includes(name) ? true : undefined,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": described || undefined,
    };
    return (
      <div>
        <label htmlFor={id} className="block font-heading text-sm font-semibold text-charcoal">
          {label}
        </label>
        {control === "textarea" ? (
          <textarea rows={4} {...props} />
        ) : (
          <input type={type} autoComplete={autoComplete} {...props} />
        )}
        {hint[name] && (
          <p id={`${id}-hint`} className="mt-1 font-body text-xs text-gray-600">
            {hint[name]}
          </p>
        )}
        {error && (
          <p id={`${id}-error`} className="mt-1 font-body text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <Form method="post" className="mt-6 flex flex-col gap-5" noValidate>
      {hasErrors && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 font-body text-sm text-red-900">
          {t("apply.error_summary")}
        </p>
      )}

      {fieldRow("name", t("apply.name_label"), "input", "text", "name")}
      {fieldRow("email", t("apply.email_label"), "input", "email", "email")}
      {fieldRow("institution", t("apply.institution_label"), "input", "text", "organization")}
      {fieldRow("plan", t("apply.plan_label"), "textarea")}
      {fieldRow("starts", t("apply.starts_label"), "input")}

      <p className="font-body text-xs text-gray-600">{t("apply.privacy")}</p>

      <div className="flex gap-3">
        {/* Not disabled while sending: a disabled button drops the focus a
            keyboard user is on. A second press is ignored instead. */}
        <Button
          type="submit"
          aria-busy={sending || undefined}
          onClick={(event) => {
            if (sending) event.preventDefault();
          }}
        >
          {t("apply.submit")}
        </Button>
        <Link to="/account" className="no-underline">
          <Button type="button" variant="secondary">
            {t("apply.cancel")}
          </Button>
        </Link>
      </div>
    </Form>
  );
}

function WaitingView({
  application,
}: {
  application: {
    name: string;
    email: string;
    institution: string | null;
    plan: string;
    starts: string | null;
    sentOn: string;
  };
}) {
  const { t } = useTranslation("account");
  const rows: Array<[string, string | null]> = [
    ["apply.field_name", application.name],
    ["apply.field_email", application.email],
    ["apply.field_institution", application.institution],
    ["apply.field_plan", application.plan],
    ["apply.field_starts", application.starts],
  ];
  return (
    <section className="mt-6 rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <h2 className="text-xl font-heading font-semibold text-charcoal">{t("apply.waiting_title")}</h2>
      <p className="mt-1 font-body text-sm text-gray-600">
        {t("apply.waiting_intro", { date: application.sentOn, email: application.email })}
      </p>
      <dl className="mt-4 flex flex-col gap-3">
        {rows
          .filter(([, value]) => value)
          .map(([key, value]) => (
            <div key={key}>
              <dt className="font-heading text-sm font-semibold text-charcoal">{t(key)}</dt>
              <dd className="font-body text-sm text-charcoal whitespace-pre-line">{value}</dd>
            </div>
          ))}
      </dl>
      <div className="mt-6 flex gap-3">
        <Link to="/account" className="no-underline">
          <Button type="button" variant="secondary">
            {t("apply.back")}
          </Button>
        </Link>
        <Form method="post">
          <input type="hidden" name="intent" value="withdraw" />
          <Button type="submit" variant="control">
            {t("apply.withdraw")}
          </Button>
        </Form>
      </div>
    </section>
  );
}
