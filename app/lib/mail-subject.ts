/**
 * The subject of the email an administrator writes to an applicant, in the
 * language the applicant applied in, or to the author of a project sent to
 * the showcase, in the language of the project's site. The texts are the
 * catalogue's `review.application.mail_subject` and
 * `review.showcase.mail_subject`, read from both catalogues here because the
 * page is in the administrator's language and the subject is not.
 *
 * @version v1.6.0-beta
 */

import en from "~/i18n/locales/en/admin.json";
import es from "~/i18n/locales/es/admin.json";

const SUBJECTS: Record<string, string> = {
  en: en.review.application.mail_subject,
  es: es.review.application.mail_subject,
};

/** The subject in `language` ("en" or "es"); English for any other value. */
export function mailSubject(language: string): string {
  return SUBJECTS[language] ?? SUBJECTS.en;
}

const SHOWCASE_SUBJECTS: Record<string, string> = {
  en: en.review.showcase.mail_subject,
  es: es.review.showcase.mail_subject,
};

/** The subject for a project whose site is in `language`; English for any other value, or none. */
export function showcaseMailSubject(language: string | null): string {
  return SHOWCASE_SUBJECTS[language ?? "en"] ?? SHOWCASE_SUBJECTS.en;
}
