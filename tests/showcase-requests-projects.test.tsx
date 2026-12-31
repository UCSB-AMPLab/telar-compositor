// @vitest-environment jsdom

/**
 * The page of one showcase project, through the route's own loader, action and
 * revalidation, against the real schema in memory and a showcase service that
 * keeps the rules of the real one.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  approve, button, calls, installRig, line, memory, open, outcomes, press, project, request, resetCalls, SECOND, service, setShowcase, showcase, shown,
} from "./helpers/request-rig";

vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));

installRig();

describe("a showcase project", () => {
  it("does not carry what is open on one project over to the next", async () => {
    showcase.push(project({ id: "proj2", title: "Another" }));
    const { router } = await open("showcase", "proj1", service());
    fireEvent.click(button("Choose a picture"));
    expect(screen.getByLabelText("Address of the picture")).toBeTruthy();
    await act(() => router.navigate("/admin/review/showcase/proj2"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Another");
    expect(screen.queryByLabelText("Address of the picture")).toBeNull();
  });

  it("shows what the gallery shows, what is for the team only, and the picture", async () => {
    const { container } = await open("showcase", "proj1", service());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("A map of voices");
    for (const text of ["Class assignment", "Spanish", "A group", "luz@example.org", "History 101", "The Compositor", "1.8.2, read from the site", "Good", "Updated each day from their site"]) {
      expect(screen.getByText(text), text).toBeTruthy();
    }
    const link = screen.getByRole("link", { name: "https://example.org/voices" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(container.querySelector("img")!.getAttribute("src")).toBe("https://example.org/a.jpg");
    expect(document.body.textContent).not.toContain("review.");
  });

  it("links and loads nothing from an address of another kind", async () => {
    setShowcase([project({ url: "javascript:alert(1)", image_url: "http://example.org/a.jpg" })]);
    const { container } = await open("showcase", "proj1", service());
    expect(screen.getByText("javascript:alert(1)").closest("a")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("No picture yet")).toBeTruthy();
  });

  it("Approve is off for contact_first until an answer is recorded", async () => {
    setShowcase([project({ consent: "contact_first" })]);
    await open("showcase", "proj1", service());
    expect(button("Approve").disabled).toBe(true);
    expect(document.getElementById(button("Approve").getAttribute("aria-describedby")!)!.textContent).toContain("asked to be contacted first");
    // The service refuses it as well, and the page has words for that.
    expect(await press("showcase", "proj1", { intent: "approve", from: "pending", seen: shown() }, service())).toMatchObject({ error: "no_permission" });

    fireEvent.click(button("They agreed, without their name"));
    await waitFor(() => expect(button("Approve").disabled).toBe(false));
    expect(showcase[0].consent).toBe("anonymous");
    expect(calls).toContainEqual(["setConsent", "proj1", "anonymous", "contact_first"]);
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(line()).toContain("The project is approved."));
    expect(showcase[0].status).toBe("approved");
    expect(outcomes().slice(-4)).toEqual([
      "showcase_consent_anonymous requested", "showcase_consent_anonymous done", "showcase_approved requested", "showcase_approved done",
    ]);
  });

  it("a second administrator sees that the project was already answered", async () => {
    const s = service();
    await open("showcase", "proj1", s);
    await press("showcase", "proj1", { intent: "decline", from: "pending", seen: shown() }, s, SECOND);
    fireEvent.click(button("Approve"));
    await waitFor(() => expect(line()).toBe("Segundo Admin answered this request first. Its state is now: Declined. Nothing was changed."));
    expect(showcase[0].status).toBe("rejected");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(outcomes().slice(-1)).toEqual(["showcase_approved failed"]);
  });

  it("names a deleted account as deleted, and nobody when the record does not say who answered", async () => {
    const s = service();
    await press("showcase", "proj1", { intent: "decline", from: "pending", seen: shown() }, s, SECOND);
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-10', admin_since = NULL WHERE id = ${SECOND}`);
    expect(await press("showcase", "proj1", { intent: "approve", from: "pending", seen: shown() }, s)).toMatchObject({ error: "already", by: { name: null, deleted: true } });
    await open("showcase", "proj1", s);
    expect(screen.getByText(/^Declined by Deleted account on /)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Segundo");
    cleanup();

    // Approved from the command line since: the record's last answer is not this one.
    showcase[0].status = "approved";
    showcase[0].reviewed_at = "2026-12-20T00:00:00Z";
    expect(await press("showcase", "proj1", { intent: "approve", from: "pending", seen: shown() }, s)).toMatchObject({ error: "already", state: "approved", by: null });
    await open("showcase", "proj1", s);
    expect(screen.getByText("Approved on Dec 20, 2026.")).toBeTruthy();
  });

  it("takes an approved project down after a question, with an entry of its own", async () => {
    setShowcase([project({ status: "approved" })]);
    await open("showcase", "proj1", service());
    fireEvent.click(button("Take it down"));
    expect(showcase[0].status).toBe("approved");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Take it down" }));
    await waitFor(() => expect(line()).toContain("The project is taken down."));
    expect(showcase[0].status).toBe("rejected");
    expect(calls).toContainEqual(["decline", "proj1", "approved", null]);
    expect(outcomes()).toEqual(["showcase_taken_down requested", "showcase_taken_down done"]);
  });

  it("shows a declined project again, with the state the page showed", async () => {
    const s = service();
    await press("showcase", "proj1", { intent: "decline", from: "pending", seen: shown() }, s);
    await open("showcase", "proj1", s);
    // An answer recorded by mistake can still be corrected.
    expect(button("They agreed, without their name")).toBeTruthy();
    fireEvent.click(button("Show it on telar.org"));
    await waitFor(() => expect(line()).toContain("The project is approved."));
    expect(screen.queryByRole("button", { name: /They agreed/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect(showcase[0].status).toBe("approved");
    expect(calls).toContainEqual(["approve", "proj1", "rejected", "2026-12-10T00:00:01Z"]);
    expect(outcomes().slice(-2)).toEqual(["showcase_approved requested", "showcase_approved done"]);
    await waitFor(() => expect(screen.getByText(/^Approved by Beatriz Admin on /)).toBeTruthy());
    fireEvent.click(button("Take it down"));
    expect(screen.getByText("It leaves telar.org within about five minutes. You can show it again later.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show it on telar.org" })).toBeNull();
  });

  it.each([
    ["declined", "rejected", "approve", "decline", "Declined"],
    ["shown", "approved", "decline", "approve", "Approved"],
  ] as const)("a page of a %s project left open through a full cycle changes nothing", async (_, status, own, reverse, word) => {
    setShowcase([project({ status, reviewed_at: "2026-12-09T00:00:00Z" })]);
    const s = service();
    await open("showcase", "proj1", s);
    const other = status === "rejected" ? "approved" : "rejected";
    await press("showcase", "proj1", { intent: own, from: status, seen: shown() }, s, SECOND);
    await press("showcase", "proj1", { intent: reverse, from: other, seen: shown() }, s, SECOND);
    expect(showcase[0].status).toBe(status);
    if (own === "approve") fireEvent.click(button("Show it on telar.org"));
    else {
      fireEvent.click(button("Take it down"));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Take it down" }));
    }
    await waitFor(() => expect(line()).toBe(`Segundo Admin answered this request first. Its state is now: ${word}. Nothing was changed.`));
    expect(showcase[0].status).toBe(status);
    expect(calls).toContainEqual([own, "proj1", status, "2026-12-09T00:00:00Z"]);
  });

  it("refuses a decision that does not say which one the page showed", async () => {
    for (const intent of ["approve", "decline"]) {
      const form: Record<string, string> = { intent, from: "pending" };
      await expect(press("showcase", "proj1", form, service())).rejects.toMatchObject({ status: 404 });
    }
    expect(calls).toEqual([]);
    expect(await press("showcase", "proj1", { intent: "approve", from: "pending", seen: "" }, service())).toEqual({ done: "approved" });
    expect(calls).toEqual([["approve", "proj1", "pending", null]]);
  });

  it("offers the other agreement on a project that waits", async () => {
    await open("showcase", "proj1", service());
    expect(button("They agreed, without their name")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "They agreed, with their name" })).toBeNull();
    cleanup();
    setShowcase([project({ consent: "anonymous" })]);
    await open("showcase", "proj1", service());
    expect(button("They agreed, with their name")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "They agreed, without their name" })).toBeNull();
  });

  it("changes an agreement with the name to one without it on a declined project", async () => {
    setShowcase([project({ status: "rejected" })]);
    await open("showcase", "proj1", service());
    fireEvent.click(button("They agreed, without their name"));
    await waitFor(() => expect(button("They agreed, with their name")).toBeTruthy());
    expect(calls).toContainEqual(["setConsent", "proj1", "anonymous", "named"]);
    expect(showcase[0]).toMatchObject({ status: "rejected", consent: "anonymous" });
    expect(line()).toBe("The author's answer is recorded.");
  });

  it("asks for the author's answer before a declined project can be shown", async () => {
    setShowcase([project({ status: "rejected", consent: "contact_first" })]);
    await open("showcase", "proj1", service());
    expect(screen.queryByRole("button", { name: "Show it on telar.org" })).toBeNull();
    expect(screen.getByText(/asked to be contacted first/)).toBeTruthy();
    fireEvent.click(button("They agreed, with their name"));
    await waitFor(() => expect(button("Show it on telar.org").disabled).toBe(false));
    expect(calls).toContainEqual(["setConsent", "proj1", "named", "contact_first"]);
    expect(showcase[0]).toMatchObject({ status: "rejected", consent: "named" });
  });

  it("says who showed a project first, and takes no state the service does not have", async () => {
    setShowcase([project({ status: "rejected" })]);
    const s = service();
    await open("showcase", "proj1", s);
    await press("showcase", "proj1", { intent: "approve", from: "rejected", seen: shown() }, s, SECOND);
    fireEvent.click(button("Show it on telar.org"));
    await waitFor(() => expect(line()).toBe("Segundo Admin answered this request first. Its state is now: Approved. Nothing was changed."));
    resetCalls();
    for (const fields of [{ intent: "approve", seen: "" }, { intent: "approve", from: "approved", seen: "" }] as Array<Record<string, string>>) {
      await expect(press("showcase", "proj1", fields, s)).rejects.toMatchObject({ status: 404 });
    }
    expect(calls).toEqual([]);
  });

  it("shows a refused picture address beside the field, with what was typed kept", async () => {
    await open("showcase", "proj1", service());
    fireEvent.click(button("Choose a picture"));
    const field = () => screen.getByLabelText("Address of the picture") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(field()));
    fireEvent.change(field(), { target: { value: "http://example.org/b.jpg" } });
    fireEvent.click(button("Use this picture"));
    await waitFor(() => expect(field().getAttribute("aria-invalid")).toBe("true"));
    expect(field().value).toBe("http://example.org/b.jpg");
    expect(document.activeElement).toBe(field());
    expect(document.getElementById(field().getAttribute("aria-describedby")!)!.textContent).toContain("has to start with https://");

    fireEvent.change(field(), { target: { value: "https://example.org/b.jpg" } });
    await waitFor(() => expect(button("Use this picture").disabled).toBe(false));
    fireEvent.click(button("Use this picture"));
    await waitFor(() => expect(screen.getByText("Picture chosen by an administrator")).toBeTruthy());
    await waitFor(() => expect(screen.queryByLabelText("Address of the picture")).toBeNull());
    expect(outcomes()).toEqual([
      "showcase_picture_set requested", "showcase_picture_set failed", "showcase_picture_set requested", "showcase_picture_set done",
    ]);
  });

  it("returns the picture to the automatic one", async () => {
    await open("showcase", "proj1", service());
    fireEvent.click(button("Use the automatic one"));
    await waitFor(() => expect(line()).toBe("The card uses the picture from the project's site. If none was found, it keeps the one it has."));
    expect(calls).toContainEqual(["useAutomaticPicture", "proj1"]);
  });
});
