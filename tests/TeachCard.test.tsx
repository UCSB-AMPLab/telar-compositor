// @vitest-environment jsdom

/**
 * The "Teach with Telar" card changes with the person's stage: an invitation,
 * an application in review, access, or a decline with the team's note. A
 * person whose access was removed after an approval is invited again, and
 * someone given access directly sees access, with no application behind it.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createRoutesStub } from "react-router";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key),
  }),
}));

import { TeachCard, teachStage, type TeachInfo } from "~/components/features/account/TeachCard";

afterEach(cleanup);

function show(info: TeachInfo) {
  const Stub = createRoutesStub([{ path: "/account", Component: () => <TeachCard info={info} /> }]);
  return render(<Stub initialEntries={["/account"]} />);
}

const application = (over: Partial<NonNullable<TeachInfo["application"]>> = {}) => ({
  status: "waiting" as const,
  note: null,
  email: "ana@example.org",
  sentOn: "3 January 2027",
  ...over,
});

describe("TeachCard", () => {
  it("the card shows invitation, waiting, approved, declined with note, and invitation after removal", () => {
    expect(teachStage({ hasAccess: false, application: null })).toBe("invitation");
    expect(teachStage({ hasAccess: false, application: application() })).toBe("waiting");
    expect(teachStage({ hasAccess: true, application: application({ status: "approved" }) })).toBe("approved");
    expect(teachStage({ hasAccess: false, application: application({ status: "declined", note: "x" }) })).toBe("declined");
    expect(teachStage({ hasAccess: false, application: application({ status: "approved" }) })).toBe("invitation");
    expect(teachStage({ hasAccess: false, application: application({ status: "withdrawn" }) })).toBe("invitation");
  });

  it("invites a person without an application to apply, with a link to the form", () => {
    show({ hasAccess: false, application: null });
    expect(screen.getByText("teach.invitation")).toBeTruthy();
    expect(screen.getByText("teach.apply").closest("a")?.getAttribute("href")).toBe("/apply");
    expect(screen.getByText("teach.how_courses_work").closest("a")?.getAttribute("href")).toBe("teach.how_courses_url");
    expect(screen.queryByText("teach.withdraw")).toBeNull();
  });

  it("shows a waiting application with its date and address, and a way to view and withdraw it", () => {
    const { container } = show({ hasAccess: false, application: application() });
    expect(screen.getByText("teach.badge_waiting")).toBeTruthy();
    expect(
      screen.getByText('teach.waiting:{"date":"3 January 2027","email":"ana@example.org"}'),
    ).toBeTruthy();
    expect(screen.getByText("teach.view").closest("a")?.getAttribute("href")).toBe("/apply");
    const form = screen.getByText("teach.withdraw").closest("form");
    expect(form?.getAttribute("action")).toBe("/apply");
    expect(container.querySelector('input[name="intent"][value="withdraw"]')).toBeTruthy();
  });

  it("shows access, with the way to create a course, when access was given directly", () => {
    show({ hasAccess: true, application: null });
    expect(screen.getByText("teach.badge_approved")).toBeTruthy();
    expect(screen.getByText("teach.approved")).toBeTruthy();
    expect(screen.getByText("teach.create_course")).toBeTruthy();
    expect(screen.queryByText("teach.apply")).toBeNull();
  });

  it("shows the team's note on a declined application, and a way to apply again", () => {
    show({ hasAccess: false, application: application({ status: "declined", note: "Please apply with a course in mind." }) });
    expect(screen.getByText("teach.badge_declined")).toBeTruthy();
    expect(screen.getByText("Please apply with a course in mind.")).toBeTruthy();
    expect(screen.getByText("teach.apply_again").closest("a")?.getAttribute("href")).toBe("/apply");
  });

  it("invites again when access was given and removed after a decline", () => {
    const declined = application({ status: "declined", note: "No." });
    expect(teachStage({ hasAccess: false, application: declined, accessRemovedAfter: true })).toBe("invitation");
    expect(teachStage({ hasAccess: false, application: declined, accessRemovedAfter: false })).toBe("declined");
    show({ hasAccess: false, application: declined, accessRemovedAfter: true });
    expect(screen.getByText("teach.invitation")).toBeTruthy();
    expect(screen.queryByText("No.")).toBeNull();
  });

  it("invites again after access was removed from an approved person", () => {
    show({ hasAccess: false, application: application({ status: "approved" }) });
    expect(screen.getByText("teach.invitation")).toBeTruthy();
    expect(screen.queryByText("teach.badge_approved")).toBeNull();
    expect(screen.queryByText("teach.create_course")).toBeNull();
  });

  it("says so when a withdrawal was refused because the team had answered", () => {
    show({ hasAccess: false, withdrawAnswered: true, application: application({ status: "declined", note: "No." }) });
    expect(screen.getByRole("status").textContent).toBe("teach.withdraw_answered");
    cleanup();
    show({ hasAccess: false, application: application({ status: "declined", note: "No." }) });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("links to the courses guide in each language", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (l: string) => JSON.parse(readFileSync(`app/i18n/locales/${l}/account.json`, "utf-8")).teach.how_courses_url;
    expect(read("en")).toBe("https://telar.org/docs/the-compositor/courses/");
    expect(read("es")).toBe("https://telar.org/guia/el-compositor/cursos/");
  });
});
