// @vitest-environment jsdom

/**
 * The page of one request sent from telar.org, through the route's own
 * loader, action and revalidation, against the real schema in memory and a
 * showcase service that keeps the rules of the real one.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { githubUsername } from "~/lib/request-telar.server";
import { removeInstructorAccess } from "~/lib/roles.server";
import { forgetRequestsOf } from "~/lib/admin-record.server";
import { useAnswerTexts } from "~/components/features/admin/RequestParts";
import {
  access, addUser, ADMIN, ANA, APPROVE, approve, button, calls, db, entries, find, get, installRig, line, memory, never, open, outcomes, press, request, SECOND, service, setTeaching, showcase, shown, teaching, wrap,
} from "./helpers/request-rig";

vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));

installRig();

describe("a request from telar.org", () => {
  it("reads a GitHub username bare, after an @, or in an address", () => {
    for (const typed of ["ana", "@ana", " ana ", "github.com/ana", "https://github.com/ana/", "https://www.github.com/ana?tab=repositories", "http://GitHub.com/@ana/repo", "github.com/ana#top"]) {
      expect(githubUsername(typed), typed).toBe("ana");
    }
    for (const typed of [null, "", "Ana Pérez", "https://example.org/ana", "ana@example.org", "ana/maps", "ana?x", "ana#x", "@ana/maps", "gitlab.com/ana"]) expect(githubUsername(typed), String(typed)).toBeNull();
  });

  it("shows the account whose username matches the one they gave, ignoring case, and never approves it unasked", async () => {
    setTeaching([request({ github: "https://github.com/ANA-perez" })]);
    await open("telar", "req1", service());
    expect((screen.getByLabelText("GitHub username") as HTMLInputElement).value).toBe("ana-PEREZ");
    expect(screen.getByText("Ana Pérez (@ana-PEREZ)")).toBeTruthy();
    expect(screen.getByText("Apr 2, 2026")).toBeTruthy();
    expect(screen.getByText(/Anyone can type any username/)).toBeTruthy();
    expect(access(ANA)).toBe(0);
    expect(calls).toEqual([["teaching", "req1"]]);
  });

  it("shows no account, and nothing to approve, when none matches or more than one does", async () => {
    addUser(8, "ANA-PEREZ", null);
    await open("telar", "req1", service());
    expect(screen.getByText(/More than one account has the username ANA-perez/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
    cleanup();
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-01' WHERE id IN (8, ${ANA})`);
    await open("telar", "req1", service());
    expect(screen.getByText(/No account has the username they gave/)).toBeTruthy();
    find("nobody/here");
    await waitFor(() => expect(screen.getByText("There is no account with the username nobody/here.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
    cleanup();
    setTeaching([request({ github: null })]);
    await open("telar", "req1", service());
    expect(screen.getByText("Enter the username of the account to approve.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
  });

  it("a username typed and not looked up approves nobody but the account on the page", async () => {
    addUser(7, "other", "Otra Persona");
    const { router } = await open("telar", "req1", service());
    fireEvent.change(screen.getByLabelText("GitHub username"), { target: { value: "@other" } });
    // Enter in the field sends the form the field is in, which finds.
    const form = (screen.getByLabelText("GitHub username") as HTMLInputElement).form!;
    expect(form.method).toBe("get");
    expect(within(form).getAllByRole("button").map((b) => b.textContent)).toEqual(["Find account"]);
    expect(button(APPROVE).form).not.toBe(form);
    expect(new FormData(button(APPROVE).form!).get("username")).toBe("ana-PEREZ");
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(router.state.location.search).toBe(`?approved=${ANA}`));
    expect([access(7), access(ANA)]).toEqual([0, 1]);
  });

  it("approving gives access to the account that was found, and then closes the request", async () => {
    addUser(7, "other", "Otra Persona");
    let accessAtClose = 0;
    const own = service();
    const s = service({
      setTeachingStatus: async (...args) => {
        accessAtClose = access(7);
        return own.setTeachingStatus(...args);
      },
    });
    const { router } = await open("telar", "req1", s);
    find("@OTHER");
    await waitFor(() => expect(screen.getByText("Otra Persona (@other)")).toBeTruthy());
    expect(router.state.location.search).toBe("?account=%40OTHER");
    expect(screen.queryByText("Ana Pérez (@ana-PEREZ)")).toBeNull();
    expect(screen.queryByText(/Anyone can type any username/)).toBeNull();
    expect(access(7)).toBe(0);
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe("Otra Persona (@other) has instructor access. The request is closed."));
    expect(document.activeElement).toBe(screen.getByRole("status"));
    expect([access(7), access(ANA)]).toEqual([1, 0]);
    expect(accessAtClose).toBe(1);
    expect(teaching[0].status).toBe("closed");
    expect(outcomes()).toEqual(["access_given done", "request_closed requested", "request_closed done"]);
    expect(screen.getByText(/^Closed by Beatriz Admin on /)).toBeTruthy();
    expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
  });

  it("approves only while the account still has the username the page showed", async () => {
    const { router } = await open("telar", "req1", service());
    memory.raw.exec(`UPDATE users SET github_login = 'renamed' WHERE id = ${ANA}`);
    addUser(9, "ana-perez", "Otra Ana");
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe("This account no longer has the username ana-PEREZ, so nothing was changed. Find the account again."));
    expect([access(ANA), access(9)]).toEqual([0, 0]);
    expect(router.state.location.search).toBe("");
    expect(entries()).toEqual([]);
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-01' WHERE id = 9`);
    expect(await approve(9, "ana-perez", service())).toMatchObject({ error: "account_changed" });
    expect(entries()).toEqual([]);
    expect(teaching[0].status).toBe("pending");
  });

  it("marks an account that is suspended, which can still be approved", async () => {
    await open("telar", "req1", service());
    expect(screen.queryByText("Suspended")).toBeNull();
    cleanup();
    memory.raw.exec(`UPDATE users SET suspended_at = '2026-12-20', suspension_reason = 'Reported as stolen' WHERE id = ${ANA}`);
    await open("telar", "req1", service());
    expect(screen.getByText("Suspended").closest("dd")!.textContent).toBe("Ana Pérez (@ana-PEREZ)Suspended");
    expect(document.body.textContent).not.toContain("Reported as stolen");
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(access(ANA)).toBe(1));
  });

  it("refuses an approval that names no account", async () => {
    for (const fields of [{}, { username: "ana-perez" }, { userId: "x", username: "ana-perez" }]) {
      await expect(press("telar", "req1", { intent: "approve", from: "pending", ...fields } as Record<string, string>, service())).rejects.toMatchObject({ status: 404 });
    }
    expect(access(ANA)).toBe(0);
  });

  it("an account that has access already is not a failure", async () => {
    memory.raw.exec(`UPDATE users SET course_access = 1 WHERE id = ${ANA}`);
    expect(await approve(ANA, "ANA-perez", service())).toBe(`/admin/review/telar/req1?approved=${ANA}`);
    expect(teaching[0].status).toBe("closed");
  });

  it("says access was given while the closing fails, twice in a row and after a reload, and offers only to close", async () => {
    let down = true;
    const own = service();
    const s = service({ setTeachingStatus: async (...args) => { if (down) throw new Error("down"); return own.setTeachingStatus(...args); } });
    const first = await open("telar", "req1", s);
    fireEvent.click(button(APPROVE));
    const stillOpen = "Ana Pérez (@ana-PEREZ) has instructor access. The request is still open. You can close it here.";
    await waitFor(() => expect(line()).toBe(stillOpen));
    expect(access(ANA)).toBe(1);
    const onlyClose = () => expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close the request"]);
    onlyClose();

    screen.getByRole("status").blur();
    fireEvent.click(button("Close the request"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("status")));
    await waitFor(() => expect(button("Close the request").disabled).toBe(false));
    expect(line()).toBe(stillOpen);
    const { search } = first.router.state.location;
    expect(search).toBe(`?approved=${ANA}`);
    cleanup();
    first.router.dispose();

    await open("telar", "req1", s, search);
    expect(line()).toBe(stillOpen);
    onlyClose();
    down = false;
    fireEvent.click(button("Close the request"));
    await waitFor(() => expect(line()).toBe("Ana Pérez (@ana-PEREZ) has instructor access. The request is closed."));
    expect(outcomes()).toEqual([
      "access_given done", "request_closed requested", "request_closed requested", "request_closed requested", "request_closed done",
    ]);
  });

  it("says it is not known whether the request is closed when it cannot be read, and closes it from the state it has", async () => {
    setTeaching([request({ status: "contacted" })]);
    memory.raw.exec(`UPDATE users SET course_access = 1 WHERE id = ${ANA}`);
    let down = true;
    const own = service();
    const s = service({ teaching: async (id) => { if (down) throw new Error("down"); return own.teaching(id); } });
    await open("telar", "req1", s, `?approved=${ANA}`);
    expect(line()).toBe("Ana Pérez (@ana-PEREZ) has instructor access. telar.org did not answer, so we don't know whether the request is closed.");
    fireEvent.click(button("Close the request"));
    await waitFor(() => expect(button("Close the request").disabled).toBe(false));
    expect(entries()).toEqual([]);
    down = false;
    fireEvent.click(button("Close the request"));
    await waitFor(() => expect(line()).toBe("Ana Pérez (@ana-PEREZ) has instructor access. The request is closed."));
    expect(calls).toContainEqual(["setTeachingStatus", "req1", "closed", "contacted"]);
  });

  const TAKEN = "Segundo Admin approved Ana Pérez (@ana-PEREZ) for this request first. Nothing was changed.";
  const ANA_CLOSED = "Ana Pérez (@ana-PEREZ) has instructor access. The request is closed.";
  const ANA_OPEN = "Ana Pérez (@ana-PEREZ) has instructor access. The request is still open. You can close it here.";
  /** A service whose requests cannot be closed. */
  const neverCloses = () => service({ setTeachingStatus: async () => { throw new Error("down"); } });
  const closings = () => calls.filter(([name]) => name === "setTeachingStatus");

  it("two administrators approving two accounts at once: one account gets access, and the other administrator is told whose", async () => {
    addUser(7, "other", "Otra Persona");
    const s = service();
    let overtake = false;
    // The second administrator approves after the request was read as open for the first.
    const overtaken = service({
      teaching: async (id) => {
        const read = { ...teaching.find((r) => r.id === id)! };
        if (overtake) {
          overtake = false;
          await approve(ANA, "ana-perez", neverCloses(), SECOND);
        }
        return read;
      },
    });
    await open("telar", "req1", overtaken, "?account=other");
    overtake = true;
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe(TAKEN));
    expect([access(7), access(ANA)]).toEqual([0, 1]);
    // The only closing asked for is the second administrator's own, and the page now offers the other.
    expect(closings()).toHaveLength(1);
    expect(teaching[0].status).toBe("pending");
    await waitFor(() => expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close the request"]));
    expect(line()).toBe(TAKEN);
    expect(entries()[0]).toMatchObject({ administrator_id: SECOND, action: "access_given", subject_ref: String(ANA), request_ref: "telar:req1" });
    expect(outcomes().filter((o) => o.startsWith("access_given"))).toHaveLength(1);
    cleanup();
    await open("telar", "req1", s, "?account=other");
    expect(line()).toBe(ANA_OPEN);
  });

  it("a page left open names the account approved since, and does not close the request", async () => {
    addUser(7, "other", "Otra Persona");
    const s = service();
    await open("telar", "req1", s, "?account=other");
    await approve(ANA, "ana-perez", s, SECOND);
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe(TAKEN));
    expect([access(7), access(ANA)]).toEqual([0, 1]);
    expect(closings()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: APPROVE })).toBeNull());
  });

  it("shows every administrator, at any address, who was approved, and leaves the focus where it was", async () => {
    addUser(7, "other", "Otra Persona");
    memory.raw.exec("UPDATE users SET course_access = 1 WHERE id = 7");
    await approve(ANA, "ana-perez", neverCloses(), SECOND);
    // An address that names another account that has access does not replace the one in the record.
    for (const search of ["", "?account=other", "?approved=7"]) {
      const { router } = await open("telar", "req1", service(), search);
      expect(line(), search).toBe(ANA_OPEN);
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Close the request"]);
      if (!search.includes("approved")) expect(document.activeElement).toBe(document.body);
      cleanup();
      router.dispose();
    }
    await approve(ANA, "ana-perez", service(), SECOND);
    await open("telar", "req1", service());
    expect(line()).toBe(ANA_CLOSED);
    expect(screen.getByText(/^Closed by Segundo Admin on /)).toBeTruthy();
  });

  it("names who closed the request when that was before the access was given", async () => {
    const s = service();
    // Another administrator closes it after this approval has read it as waiting.
    const overtaken = service({
      teaching: async (id) => {
        const read = structuredClone(await s.teaching(id));
        await press("telar", "req1", { intent: "close", from: "pending" }, s, SECOND);
        await new Promise((r) => setTimeout(r, 5));
        return read;
      },
    });
    await approve(ANA, "ana-perez", overtaken);
    await open("telar", "req1", s);
    expect(line()).toContain("Segundo Admin closed this request. Ana Pérez (@ana-PEREZ) has instructor access all the same.");
    expect(within(screen.getByRole("status")).getByRole("link").getAttribute("href")).toBe(`/admin/people/${ANA}`);
    cleanup();
    await open("telar", "req1", s, "", SECOND);
    expect(line()).toBe(ANA_CLOSED);
  });

  it("does not name whoever closed it when the account had been given access by then", async () => {
    const s = service();
    await approve(ANA, "ana-perez", neverCloses());
    await new Promise((r) => setTimeout(r, 5));
    await press("telar", "req1", { intent: "close", from: "pending" }, s, SECOND);
    await open("telar", "req1", s);
    expect(line()).toBe(ANA_CLOSED);
  });

  it("while the request is open, a wrong approval is corrected by removing the access and approving the right account", async () => {
    addUser(7, "other", "Otra Persona");
    await approve(ANA, "ana-perez", neverCloses(), SECOND);
    expect(await approve(7, "other", service())).toEqual({ error: "taken", name: "Ana Pérez (@ana-PEREZ)", by: { name: "Segundo Admin", deleted: false } });
    await removeInstructorAccess(db, ADMIN, ANA);
    await open("telar", "req1", service(), "?account=other");
    expect(line()).toBe("");
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe("Otra Persona (@other) has instructor access. The request is closed."));
    expect([access(7), access(ANA)]).toEqual([1, 0]);
  });

  it("refuses someone who stopped being an administrator before the form arrived, whatever it says", async () => {
    memory.raw.exec(`UPDATE users SET admin_since = NULL WHERE id = ${ADMIN}`);
    const forms: Record<string, string>[] = [
      { intent: "approve", from: "pending", userId: "7", username: "nobody" },
      { intent: "close", from: "" },
    ];
    for (const fields of forms) {
      await expect(press("telar", "req1", fields, never()), fields.intent).rejects.toMatchObject({ status: 404 });
    }
  });

  it("names no other administrator to someone who stopped being one while waiting", async () => {
    addUser(7, "other", "Otra Persona");
    const leave = () => memory.raw.exec(`UPDATE users SET admin_since = NULL WHERE id = ${ADMIN}`);
    const s = service();
    const late = service({
      setTeachingStatus: async () => { leave(); return { ok: false, reason: "already", status: "closed" }; },
      teaching: async () => { leave(); return request({ status: "closed" }); },
      decline: async () => { leave(); return { ok: false, reason: "already", status: "rejected" }; },
    });
    const back = () => memory.raw.exec(`UPDATE users SET admin_since = '2026-01-01T00:00:00Z' WHERE id = ${ADMIN}`);
    await press("telar", "req1", { intent: "close", from: "pending" }, s, SECOND);
    await press("showcase", "proj1", { intent: "decline", from: "pending", seen: "" }, s, SECOND);
    await expect(press("telar", "req1", { intent: "close", from: "pending" }, late)).rejects.toMatchObject({ status: 404 });
    back();
    await expect(approve(ANA, "ana-perez", late)).rejects.toMatchObject({ status: 404 });
    back();
    await expect(press("showcase", "proj1", { intent: "decline", from: "pending", seen: "" }, late)).rejects.toMatchObject({ status: 404 });
    back();
    setTeaching([request()]);
    await approve(ANA, "ana-perez", s, SECOND);
    leave();
    await expect(approve(7, "other", s)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps the username field, with the focus, when an account is found, and sets it to that account's", async () => {
    addUser(7, "other", "Otra Persona");
    await open("telar", "req1", service());
    const field = screen.getByLabelText("GitHub username") as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: "@OTHER" } });
    fireEvent.submit(field.form!);
    await waitFor(() => expect(screen.getByText("Otra Persona (@other)")).toBeTruthy());
    expect(screen.getByLabelText("GitHub username")).toBe(field);
    expect(document.activeElement).toBe(field);
    await waitFor(() => expect(field.value).toBe("other"));
  });

  it("the link that reads the request again keeps the account the address names", async () => {
    addUser(7, "other", "Otra Persona");
    const lost = await open("telar", "req1", neverCloses(), "?account=other");
    fireEvent.click(button("Close"));
    await waitFor(() => expect(line()).toContain("the result is not known"));
    expect(within(screen.getByRole("status")).getByRole("link").getAttribute("href")).toBe("/admin/review/telar/req1?account=other");
    cleanup();
    lost.router.dispose();
    memory.raw.exec("UPDATE users SET course_access = 1 WHERE id = 7");
    await open("telar", "req1", service({ teaching: async () => { throw new Error("down"); } }), "?approved=7");
    expect(screen.getByRole("link", { name: "Try again" }).getAttribute("href")).toBe("/admin/review/telar/req1?approved=7");
  });

  it("says that a request gone from telar.org is gone, and that the account has access", async () => {
    const s = service({ setTeachingStatus: async () => { setTeaching([]); return { ok: false, reason: "not_found" }; } });
    await open("telar", "req1", s);
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe("Ana Pérez (@ana-PEREZ) has instructor access. This request is no longer on telar.org."));
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("ignores ?approved for an account without access, a deleted one, or none", async () => {
    memory.raw.exec(`UPDATE users SET course_access = 1, deleted_at = '2026-12-01' WHERE id = ${SECOND}`);
    for (const value of [ANA, SECOND, 999, "x", "1 OR 1"]) {
      await open("telar", "req1", service(), `?approved=${value}`);
      expect(line(), String(value)).toBe("");
      expect(button(APPROVE)).toBeTruthy();
      cleanup();
    }
  });

  it("leads to the page that says access was given when the entry for the closing cannot be written", async () => {
    memory.raw.exec("CREATE TRIGGER refuse_close BEFORE INSERT ON admin_actions WHEN NEW.action = 'request_closed' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect(await approve(ANA, "ana-perez", service())).toBe(`/admin/review/telar/req1?approved=${ANA}`);
    expect(access(ANA)).toBe(1);
    expect(teaching[0].status).toBe("pending");
  });

  it("gives no access for a request another administrator has answered, and names them", async () => {
    const s = service();
    await open("telar", "req1", s);
    await press("telar", "req1", { intent: "close", from: "pending" }, s, SECOND);
    fireEvent.click(button(APPROVE));
    await waitFor(() => expect(line()).toBe("Segundo Admin answered this request first. Its state is now: Closed. Nothing was changed."));
    expect(access(ANA)).toBe(0);
  });

  it("gives no access when the request was marked as contacted after the page was opened", async () => {
    setTeaching([request({ status: "contacted" })]);
    expect(await approve(ANA, "ana-perez", service())).toEqual({ error: "already", state: "contacted", by: null });
    expect(access(ANA)).toBe(0);
  });

  it("after the approved account is deleted, an open request is approved again for another account and nothing names the deleted one", async () => {
    addUser(7, "other", "Otra Persona");
    await approve(ANA, "ana-perez", neverCloses(), SECOND);
    memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-02T00:00:00Z', course_access = 0, github_login = 'deleted-${ANA}', github_name = NULL WHERE id = ${ANA}`);
    await db.batch([forgetRequestsOf(db, ANA)] as never);
    expect(entries().filter((e) => e.action === "access_given")).toMatchObject([{ subject_ref: String(ANA), request_ref: null }]);

    // The same request when it had been closed: its page names no account.
    setTeaching([request({ status: "closed" })]);
    await open("telar", "req1", service());
    expect(document.body.textContent).not.toMatch(/ana-PEREZ|deleted-/);
    expect(screen.queryByRole("button", { name: /^Approve/ })).toBeNull();
    cleanup();
    setTeaching([request()]);

    await open("telar", "req1", service(), "?account=other");
    expect(document.body.textContent).not.toMatch(/@ana-PEREZ|deleted-/);
    expect(line()).toBe("");
    cleanup();
    expect(await approve(7, "other", service())).toBe("/admin/review/telar/req1?approved=7");
    expect(access(7)).toBe(1);
  });

  it("a page that could not read the request closes nothing when it is closed already", async () => {
    setTeaching([request({ status: "closed" })]);
    expect(await press("telar", "req1", { intent: "close", from: "" }, service())).toEqual({ error: "already", state: "closed", by: null });
    expect(calls).toEqual([["teaching", "req1"]]);
    expect(entries()).toEqual([]);
  });

  it("gives no access when telar.org does not answer", async () => {
    expect(await approve(ANA, "ana-perez", service({ teaching: async () => { throw new Error("x"); } }))).toEqual({ error: "not_read" });
    expect(access(ANA)).toBe(0);
    expect(entries()).toEqual([]);
  });

  it("marks a request as contacted, after which it can still be approved, and sends the state the page showed", async () => {
    const s = service();
    await open("telar", "req1", s);
    fireEvent.click(button("Mark as contacted"));
    await waitFor(() => expect(screen.getByText(/^Contacted by Beatriz Admin on /)).toBeTruthy());
    await waitFor(() => expect(button("Close").disabled).toBe(false));
    expect(screen.queryByRole("button", { name: "Mark as contacted" })).toBeNull();
    fireEvent.click(button("Approve this account"));
    await waitFor(() => expect(teaching[0].status).toBe("closed"));
    expect(calls.filter(([name]) => name === "setTeachingStatus")).toEqual([
      ["setTeachingStatus", "req1", "contacted", "pending"], ["setTeachingStatus", "req1", "closed", "contacted"],
    ]);
  });

  it("refuses a form that carries no state, or one the service does not have", async () => {
    for (const from of [undefined, "closed", "x"]) {
      const fields: Record<string, string> = { intent: "close" };
      if (from) fields.from = from;
      await expect(press("telar", "req1", fields, service())).rejects.toMatchObject({ status: 404 });
    }
    await expect(press("showcase", "proj1", { intent: "decline", from: "rejected", seen: "" }, service())).rejects.toMatchObject({ status: 404 });
    await expect(press("showcase", "proj1", { intent: "consent_named", from: "x" }, service())).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual([]);
  });

  it("an unknown result is said to be unknown, and a request telar.org no longer has is said to be gone", async () => {
    const s = service({ setTeachingStatus: async () => { throw new Error("x"); } });
    const { router } = await open("telar", "req1", s);
    fireEvent.click(button("Close"));
    await waitFor(() => expect(line()).toContain("the result is not known"));
    expect(line()).not.toContain("Nothing was changed");
    expect(within(screen.getByRole("status")).getByRole("link").getAttribute("href")).toBe("/admin/review/telar/req1");
    cleanup();
    router.dispose();

    const again = await open("telar", "req1", service());
    setTeaching([]);
    fireEvent.click(button("Close"));
    await waitFor(() => expect(line()).toBe("This request is no longer on telar.org."));
    expect(again.router.state.errors).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("a request that cannot be read is a page that says so, not a 404", async () => {
    for (const source of ["telar", "showcase"] as const) {
      const down = service({ teaching: async () => { throw new Error("x"); }, showcase: async () => { throw new Error("x"); } });
      await open(source, "req1", down);
      expect(screen.getByText(/this request could not be read/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Try again" })).toBeTruthy();
      cleanup();
    }
  });

  it("approves a request from the Contacted tab as from Waiting, closing it from the state it showed", async () => {
    setTeaching([request({ status: "contacted" })]);
    expect(await approve(ANA, "ana-perez", service(), ADMIN, "contacted")).toBe(`/admin/review/telar/req1?approved=${ANA}`);
    expect(access(ANA)).toBe(1);
    expect(teaching[0].status).toBe("closed");
    expect(calls).toContainEqual(["setTeachingStatus", "req1", "closed", "contacted"]);
  });

  describe("an approval for the wrong account", () => {
    const NEXT = "The request stays closed. To give access to the right person, find them under People and give them access on their page.";

    it("says who the request was approved for, that they no longer have access, and links to People with the username given", async () => {
      const s = service();
      await approve(ANA, "ana-perez", s);
      await removeInstructorAccess(db, ADMIN, ANA);
      expect(access(ANA)).toBe(0);
      await open("telar", "req1", s);
      expect(screen.getByText("This request was approved for Ana Pérez (@ana-PEREZ), who no longer has instructor access.")).toBeTruthy();
      expect(screen.getByText(NEXT)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Find them in People" }).getAttribute("href")).toBe("/admin/people?q=ANA-perez");
      expect(screen.queryByRole("button", { name: APPROVE })).toBeNull();
      expect(screen.queryByRole("button", { name: "Close the request" })).toBeNull();
    });

    it("links to People without a search when the request gave no username", async () => {
      setTeaching([request({ github: null })]);
      const s = service();
      await approve(ANA, "ana-perez", s);
      await removeInstructorAccess(db, ADMIN, ANA);
      await open("telar", "req1", s);
      expect(screen.getByRole("link", { name: "Find them in People" }).getAttribute("href")).toBe("/admin/people");
    });

    it("names nobody when the account was deleted", async () => {
      const s = service();
      await approve(ANA, "ana-perez", s);
      await removeInstructorAccess(db, ADMIN, ANA);
      memory.raw.exec(`UPDATE users SET deleted_at = '2026-12-02T00:00:00Z', github_login = 'deleted-${ANA}', github_name = NULL WHERE id = ${ANA}`);
      await open("telar", "req1", s);
      expect(screen.getByText("This request was approved for an account that has since been deleted.")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/ana-PEREZ|Ana Pérez \(|deleted-/);
    });

    it("says nothing of it for a request that was never approved, or that still has its holder", async () => {
      const s = service();
      await press("telar", "req1", { intent: "close", from: "pending" }, s);
      await open("telar", "req1", s);
      expect(document.body.textContent).not.toContain("no longer has instructor access");
      expect(screen.queryByRole("link", { name: "Find them in People" })).toBeNull();
      cleanup();
      setTeaching([request()]);
      await approve(ANA, "ana-perez", s);
      await open("telar", "req1", s);
      expect(screen.queryByRole("link", { name: "Find them in People" })).toBeNull();
    });

    it("tells a request whose account still has access to remove the access on their page first", async () => {
      const s = service();
      await approve(ANA, "ana-perez", s);
      await open("telar", "req1", s);
      expect(screen.getByText(/If this is the wrong person, remove their access on their page first\./)).toBeTruthy();
      const links = screen.getAllByRole("link", { name: "Open this person" });
      expect(links.map((a) => a.getAttribute("href"))).toContain(`/admin/people/${ANA}`);
      cleanup();
      await removeInstructorAccess(db, ADMIN, ANA);
      await open("telar", "req1", s);
      expect(document.body.textContent).not.toContain("If this is the wrong person");
    });
  });

  it("shows what a stranger wrote as text", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    setTeaching([request({ name: evil, course: evil, institution: evil, github: null, email: "a@b.org,c@d.org" })]);
    const { container } = await open("telar", "req1", service());
    expect(container.querySelector("img")).toBeNull();
    const shown = [...container.querySelectorAll("dd")].filter((d) => d.textContent === evil);
    expect(shown).toHaveLength(3);
    for (const d of shown) {
      expect(d.getAttribute("dir")).toBe("auto");
      expect(d.className).toContain("break-words");
    }
    expect(screen.queryByRole("link", { name: "Write an email" })).toBeNull();
  });
});

describe("who answered", () => {
  it("is named without a date when there is none", () => {
    let texts: ReturnType<typeof useAnswerTexts>;
    const Probe = () => { texts = useAnswerTexts(); return null; };
    wrap(<Probe />);
    expect(texts!.answered("closed", { by: { name: "Ana", deleted: false }, at: null })).toBe("Closed by Ana.");
    expect(texts!.answered("closed", { by: null, at: null })).toBe("Closed");
  });
});
