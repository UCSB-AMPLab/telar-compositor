// @vitest-environment jsdom

/**
 * What a line of the record shows about a project: its title when the page has
 * one, with the kind under it, and the kind alone when it has none.
 *
 * @version v1.6.0-beta
 */

import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import en from "~/i18n/locales/en/admin.json";
import AdministratorsPage from "~/routes/_admin.administrators";

afterEach(cleanup);

async function show(title?: string) {
  const i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({ lng: "en", ns: ["admin"], defaultNS: "admin", resources: { en: { admin: en } }, interpolation: { escapeValue: false } });
  const data = {
    administrators: [], olderBefore: null, meId: 1,
    record: [{ id: 1, action: "showcase_approved", outcome: "done", administrator: { id: 1, name: "Me", deleted: false }, about: { kind: "link", source: "showcase", ref: "s 1", title }, when: "May 1" }],
  };
  const Stub = createRoutesStub([{ path: "/", Component: AdministratorsPage as never, loader: () => data, HydrateFallback: () => null }]);
  render(<I18nextProvider i18n={i18n}><Stub /></I18nextProvider>);
  return screen.findByRole("link", { name: title ?? "Showcase project" });
}

it("a line with a title links with it, breaks a long one, and says under it what it is", async () => {
  const link = await show("Landscapes");
  expect(link.getAttribute("href")).toBe("/admin/review/showcase/s%201");
  expect(link.getAttribute("dir")).toBe("auto");
  expect(link.className).toContain("overflow-wrap:anywhere");
  expect(link.parentElement?.textContent).toBe("LandscapesShowcase project");
});

it("a line without a title links with what it is", async () => {
  expect((await show()).getAttribute("href")).toBe("/admin/review/showcase/s%201");
});

it("a line about an application names the applicant and links to the application", async () => {
  const i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({ lng: "en", ns: ["admin"], defaultNS: "admin", resources: { en: { admin: en } }, interpolation: { escapeValue: false } });
  const data = {
    administrators: [], olderBefore: null, meId: 1,
    record: [{
      id: 1, action: "application_approved", outcome: "done", administrator: { id: 1, name: "Me", deleted: false }, when: "May 1",
      about: { kind: "person", person: { id: 3, name: "Ana", deleted: false }, link: { source: "application", ref: "7" } },
    }],
  };
  const Stub = createRoutesStub([{ path: "/", Component: AdministratorsPage as never, loader: () => data, HydrateFallback: () => null }]);
  render(<I18nextProvider i18n={i18n}><Stub /></I18nextProvider>);
  const link = await screen.findByRole("link", { name: "Application" });
  expect(link.getAttribute("href")).toBe("/admin/review/application/7");
  expect(link.parentElement?.textContent).toBe("AnaApplication");
});
