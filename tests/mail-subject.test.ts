/**
 * The subject of the email to an applicant is the catalogue's text in the
 * language the applicant applied in, whatever language the administrator reads,
 * and the one to a project's author follows the language of the project's site.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi } from "vitest";

vi.mock("~/i18n/locales/en/admin.json", () => ({ default: { review: { application: { mail_subject: "ENGLISH" }, showcase: { mail_subject: "PROJECT" } } } }));
vi.mock("~/i18n/locales/es/admin.json", () => ({ default: { review: { application: { mail_subject: "ESPAÑOL" }, showcase: { mail_subject: "PROYECTO" } } } }));

import { mailSubject, showcaseMailSubject } from "~/lib/mail-subject";

describe("mailSubject", () => {
  it("reads the catalogue of the applicant's language, and English for any other value", () => {
    expect(mailSubject("es")).toBe("ESPAÑOL");
    expect(mailSubject("en")).toBe("ENGLISH");
    expect(mailSubject("fr")).toBe("ENGLISH");
    expect(mailSubject("")).toBe("ENGLISH");
  });
});

describe("showcaseMailSubject", () => {
  it("reads the catalogue of the site's language, and English for any other value or none", () => {
    expect(["es", "en", "other", null].map(showcaseMailSubject)).toEqual(["PROYECTO", "PROJECT", "PROJECT", "PROJECT"]);
  });
});
