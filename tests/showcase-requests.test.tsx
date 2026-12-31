// @vitest-environment jsdom

/**
 * The list of requests and the number on its tab, against the real schema in
 * memory and a showcase service that keeps the rules of the real one: the list
 * and the number when the service answers, fails or stays silent, the limit of
 * a call, the record of each change, and the staging build's configuration.
 *
 * @version v1.6.0-beta
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, RouterProvider, createMemoryRouter } from "react-router";
import { listAdminActions } from "~/lib/admin-record.server";
import { PAGE_SIZE, READERS, countWaiting, listRequests, type RequestSourceReader } from "~/lib/requests.server";
import { SHOWCASE_LIMIT_MS, callShowcase, pageOf, requestEnv, whoAnswered, withRecord, type ServiceResult, type ShowcaseService } from "~/lib/showcase.server";
import { AdminNav } from "~/components/layout/AdminNav";
import { loader as layoutLoader } from "~/routes/_admin";
import AdminOverview, { loader as overviewLoader } from "~/routes/_admin._index";
import AdminAdministrators, { loader as administratorsLoader } from "~/routes/_admin.administrators";
import { loader as listLoader } from "~/routes/_admin.review";
import * as pageRoute from "~/routes/_admin.review.$source.$id";
import {
  ADMIN, approve, calls, ctx, db, entries, envWith, get, installRig, memory, never, oneRequest, open, outcomes, press, project, request, run, SECOND, seedApplication, service, setShowcase, setTeaching, showcase, showList, shown, silent, teaching, wrap,
} from "./helpers/request-rig";

vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));

installRig();

describe("the list", () => {
  it("without the binding, telar.org is not mentioned", async () => {
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    const data = await showList();
    expect(data).toMatchObject({ telarOrg: "absent", waiting: 1 });
    expect(document.body.textContent).not.toMatch(/telar\.org|showcase/i);
    for (const source of ["telar", "showcase"]) {
      await expect(run(pageRoute.loader, { request: get("/x"), context: ctx(), params: { source, id: "req1" } })).rejects.toMatchObject({ status: 404 });
    }
    const layout = (await run(layoutLoader, { request: get("/admin"), context: ctx(), params: {} })) as { waitingOnTelarOrg: unknown };
    expect(layout.waitingOnTelarOrg).toBeNull();
  });

  it("merges the three sources, names where a request comes from, and counts all of them", async () => {
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    const data = await showList(service());
    expect(data.rows.map((r) => r.source)).toEqual(["telar", "showcase", "application"]);
    expect(data).toMatchObject({ telarOrg: "ok", waiting: 3 });
    expect(screen.getByText("Ana Pérez, from telar.org")).toBeTruthy();
    expect(screen.getByText("Maps of the coast")).toBeTruthy();
    expect(screen.getByText(/projects sent to the showcase/)).toBeTruthy();
  });

  it("names each answered state in words", async () => {
    setTeaching([request({ status: "closed" }), request({ id: "req2", status: "contacted" })]);
    setShowcase([project({ status: "rejected" }), project({ id: "p2", status: "approved" })]);
    await showList(service(), "/admin/review?filter=answered");
    for (const word of ["Closed", "Declined", "Approved"]) expect(screen.getByText(word)).toBeTruthy();
    // A contacted request is not answered: it has a tab of its own.
    expect(screen.queryByText("Contacted")).toBeNull();
    expect(document.body.textContent).not.toContain("review.");
    cleanup();
    await showList(service(), "/admin/review?filter=contacted");
    expect(screen.getByText("Ana Pérez, from telar.org")).toBeTruthy();
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.queryByText("Closed")).toBeNull();
    expect(document.body.textContent).not.toContain("review.");
  });

  it("a service that never answers leaves applications listed and says so within 3 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    let done = false;
    // The answered tab needs two calls, one for its rows and one for the count: they wait together.
    const listed = showList(never(), "/admin/review?filter=answered").then((d) => { done = true; return d; });
    await vi.advanceTimersByTimeAsync(SHOWCASE_LIMIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await listed).toMatchObject({ telarOrg: "unavailable", waiting: 1 });
    expect(SHOWCASE_LIMIT_MS).toBe(3000);
    cleanup();
    const waiting = showList(never());
    await vi.advanceTimersByTimeAsync(SHOWCASE_LIMIT_MS);
    expect((await waiting).rows).toHaveLength(1);
    expect(screen.getByText(/Requests from telar\.org could not all be read, so some may be missing here/)).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("with no rows, says that telar.org could not be read and not that there is nothing", async () => {
    const down = service({ list: async () => { throw new Error("down"); } });
    for (const address of ["/admin/review", "/admin/review?filter=answered"]) {
      expect((await showList(down, address)).rows).toEqual([]);
      expect(screen.getByText(/Requests from telar\.org could not all be read/)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/Nothing to review|No requests have been answered/);
      cleanup();
    }
  });

  it("asks the service once for the rows, the count, and the number on the tab of one request", async () => {
    const c = ctx(service());
    const args = { request: get("/admin/review"), context: c, params: {} };
    const [layout] = await Promise.all([run(layoutLoader, args), run(listLoader, args)]) as [{ waitingOnTelarOrg: Promise<number> }, unknown];
    expect(await layout.waitingOnTelarOrg).toBe(2);
    // The page also reads the contacted tab, for the number on it.
    expect(calls).toEqual([["list", "waiting"], ["list", "contacted"]]);
    await run(listLoader, { ...args, context: ctx(service()) });
    expect(calls).toHaveLength(4);
  });

  it("holds the contacted requests on a tab of their own, in the number on its label and in its rows", async () => {
    setTeaching([
      request({ id: "w1", status: "pending", created_at: "2026-12-05T10:00:00Z" }),
      request({ id: "c1", status: "contacted", name: "Rosa Gil", created_at: "2026-12-04T10:00:00Z" }),
      request({ id: "c2", status: "contacted", name: "Luis Soto", created_at: "2026-12-03T10:00:00Z" }),
      request({ id: "x1", status: "closed", name: "Closed Person", created_at: "2026-12-02T10:00:00Z" }),
    ]);
    setShowcase([project({ status: "approved" })]);
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    const contacted = await showList(service(), "/admin/review?filter=contacted");
    expect(contacted.rows.map((r) => r.from)).toEqual(["Rosa Gil", "Luis Soto"]);
    expect(contacted).toMatchObject({ contacted: 2, waiting: 2 });
    expect(screen.getByRole("link", { name: "Contacted (2)" }).getAttribute("href")).toBe("/admin/review?filter=contacted");
    expect(screen.getByRole("link", { name: "Contacted (2)" }).getAttribute("aria-current")).toBe("true");
    cleanup();
    const answered = await showList(service(), "/admin/review?filter=answered");
    // A contacted request is not answered; the approved project is.
    expect(answered.rows.map((r) => r.from).sort()).toEqual(["Closed Person", "Luz Marina"]);
    cleanup();
    // The waiting tab and its number leave the contacted requests out.
    const waiting = await showList(service());
    expect(waiting.rows.map((r) => r.from).sort()).toEqual(["Ana Pérez", "applicant1"]);
    expect(waiting.waiting).toBe(2);
  });

  it("does not rely on the service to filter: each tab holds only the requests in its own state", async () => {
    setTeaching([
      request({ id: "w1", status: "pending", name: "Waits" }),
      request({ id: "c1", status: "contacted", name: "Written to" }),
      request({ id: "x1", status: "closed", name: "Shut" }),
    ]);
    setShowcase([]);
    const all = service({ list: async () => ({ showcase: [], teaching: structuredClone(teaching) }) });
    for (const [filter, name] of [["contacted", "Written to"], ["answered", "Shut"], ["waiting", "Waits"]]) {
      const data = await showList(all, `/admin/review?filter=${filter}`);
      expect(data.rows.map((r) => r.from), filter).toEqual([name]);
      cleanup();
    }
  });

  it("says that contacted requests could not be read, rather than failing, when the service answers something else", async () => {
    const odd = service({ list: async () => ({ showcase: [], teaching: null }) as never });
    const data = await showList(odd, "/admin/review?filter=contacted");
    expect(data).toMatchObject({ telarOrg: "unavailable", rows: [] });
    expect(screen.getByText(/Requests from telar\.org could not all be read/)).toBeTruthy();
  });

  it("shows no application or project on the contacted tab, whatever the service answers", async () => {
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    memory.raw.exec("UPDATE instructor_applications SET status = 'approved' WHERE id = 1");
    setShowcase([project({ status: "approved" })]);
    const everything = service({ list: async () => ({ showcase: structuredClone(showcase), teaching: [] }) });
    const data = await showList(everything, "/admin/review?filter=contacted");
    expect(data.rows).toEqual([]);
    expect(screen.getByText("There are no open requests from people you have contacted.")).toBeTruthy();
  });

  it("keeps nothing on the bindings themselves, which outlive the request", async () => {
    const env = envWith(service());
    await listRequests(db, env, "waiting");
    const before = calls.length;
    await listRequests(db, env, "waiting");
    expect(calls.length).toBe(before * 2);
    const [first, next] = [requestEnv({ env }), requestEnv({ env })];
    await listRequests(db, first, "waiting");
    await listRequests(db, next, "waiting");
    expect(calls.length).toBe(before * 2 + 2);
  });

  it("a telar.org source that throws is unavailable, and the Compositor's own failure stays an error", async () => {
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    const boom = async () => { throw new Error("secret text"); };
    const telar = { ...READERS.telar!, list: boom, countWaiting: boom } as RequestSourceReader;
    const env = oneRequest(service());
    const got = await listRequests(db, env, "waiting", { readers: { ...READERS, telar } });
    expect(got).toMatchObject({ telarOrg: "unavailable", waiting: 2 });
    expect(got.rows.map((r) => r.source)).toEqual(["showcase", "application"]);
    expect(await countWaiting(db, env, { ...READERS, telar }).telarOrg).toBe(1);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("secret text");

    const application = { ...READERS.application!, list: boom, countWaiting: boom } as RequestSourceReader;
    await expect(listRequests(db, env, "waiting", { readers: { application } })).rejects.toThrow("secret text");
    await expect(countWaiting(db, env, { application }).compositor).rejects.toThrow("secret text");
  });

  it("pages two sources' rows of the same second, one with milliseconds and one without, once each", async () => {
    setShowcase([]);
    // 49 newer applications fill the page but for one row; the pair of one second is on either side of its end.
    for (let i = 1; i <= PAGE_SIZE - 1; i++) seedApplication(i, `2026-12-06T10:00:${String(i % 60).padStart(2, "0")}.000Z`);
    seedApplication(90, "2026-12-05T10:00:00.000Z");
    const first = await listRequests(db, oneRequest(service()), "waiting");
    const second = await listRequests(db, oneRequest(service()), "waiting", { page: first.next });
    // As text, "…00Z" is after "…00.000Z", so it is the newer of the two.
    expect(first.rows.at(-1)).toMatchObject({ source: "telar", id: "req1" });
    expect(second.rows.map((r) => [r.source, r.id])).toEqual([["application", "90"]]);
    expect(second.next).toBeNull();
  });

  it("orders rows of one date by id, descending as text, and continues after the cursor's in that order", () => {
    const row = (id: string) => ({ source: "telar" as const, id, title: "", from: "", receivedAt: "2026-12-05T10:00:00Z", status: "waiting" as const });
    const rows = ["9", "b", "10", "a"].map(row);
    const at = (id: string | null, sameDate = true) => ({ receivedAt: "2026-12-05T10:00:00Z", id, sameDate });
    const ids = (after: Parameters<typeof pageOf>[1], limit = 10) => pageOf(rows, after, limit).map((r) => r.id);
    expect(ids(null)).toEqual(["b", "a", "9", "10"]);
    expect(ids(null, 2)).toEqual(["b", "a"]);
    expect(ids(at("a"))).toEqual(["9", "10"]);
    expect(ids(at(null))).toEqual(["b", "a", "9", "10"]);
    expect(ids(at(null, false))).toEqual([]);
  });
});

describe("the overview", () => {
  async function showOverview(s?: ShowcaseService) {
    const c = ctx(s);
    const args = { request: get("/admin"), context: c, params: {} };
    const [data] = await Promise.all([run(overviewLoader, args), run(layoutLoader, args)]);
    wrap(<MemoryRouter><AdminOverview {...({ loaderData: data } as unknown as ComponentProps<typeof AdminOverview>)} /></MemoryRouter>);
  }
  const requests = () => within(screen.getByRole("region", { name: "To review" })).getAllByRole("row").slice(1);

  it("lists the newest five of every kind, with the pills, senders and links of the review page, and counts all", async () => {
    for (let i = 1; i <= 4; i++) seedApplication(i, `2026-12-01T10:00:0${i}.000Z`);
    await showOverview(service());
    expect(screen.getByRole("heading", { name: "To review (6)" })).toBeTruthy();
    const shown = requests().map((r) => [...r.querySelectorAll("td")].slice(0, 3).map((c) => c.textContent));
    expect(shown.slice(0, 3)).toEqual([
      ["Instructor", "Maps of the coast", "Ana Pérez, from telar.org"], ["Showcase", "A map of voices", "Luz Marina"], ["Instructor", "A course", "applicant4"],
    ]);
    expect(shown).toHaveLength(5);
    const links = () => screen.getAllByRole("link").filter((a) => a.getAttribute("href")!.startsWith("/admin/review/")).map((a) => a.getAttribute("href"));
    const here = links();
    expect(here.slice(0, 3)).toEqual(["/admin/review/telar/req1", "/admin/review/showcase/proj1", "/admin/review/application/4"]);
    // One call for the rows, the count and the tab.
    expect(calls).toEqual([["list", "waiting"]]);
    cleanup();
    await showList(service());
    expect(links().slice(0, 5)).toEqual(here);
  });

  it("does not say that nothing waits when telar.org did not answer", async () => {
    const down = service({ list: async () => { throw new Error("down"); } });
    await showOverview(down);
    expect(screen.getByText(/Requests from telar\.org could not all be read, so some may be missing here/)).toBeTruthy();
    expect(screen.queryByText("Nothing to review.")).toBeNull();
    cleanup();
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    await showOverview(down);
    expect(screen.getByText(/Requests from telar\.org could not all be read, so some may be missing here/)).toBeTruthy();
    expect(requests()).toHaveLength(1);
  });

  it("says that nothing waits when telar.org answered, or is not connected", async () => {
    setTeaching([]);
    setShowcase([]);
    for (const s of [service(), undefined]) {
      await showOverview(s);
      expect(screen.getByText("Nothing to review.")).toBeTruthy();
      expect(document.body.textContent).not.toContain("telar.org");
      cleanup();
    }
  });
});

describe("the number on the tab", () => {
  it("does not wait for telar.org, and adds its number when it arrives", async () => {
    seedApplication(1, "2026-12-01T10:00:00.000Z");
    let answer: (v: unknown) => void = () => {};
    const slow = service({ list: () => new Promise((resolve) => { answer = resolve as never; }) });
    const data = (await run(layoutLoader, { request: get("/admin"), context: ctx(slow), params: {} })) as { waiting: number; waitingOnTelarOrg: Promise<number | null> };
    expect(data.waiting).toBe(1);

    await act(async () => {
      wrap(<MemoryRouter><AdminNav counts={{ review: data.waiting }} later={{ review: data.waitingOnTelarOrg }} /></MemoryRouter>);
    });
    const tab = () => screen.getByRole("link", { name: /To review/ }).textContent;
    expect(tab()).toBe("To review(1)");
    await act(async () => { answer({ teaching, showcase }); await data.waitingOnTelarOrg; });
    await waitFor(() => expect(tab()).toBe("To review(3)"));
  });

  it("stays the Compositor's own when telar.org fails", async () => {
    const data = (await run(layoutLoader, {
      request: get("/admin"), context: ctx(service({ list: async () => { throw new Error("down"); } })), params: {},
    })) as { waiting: number; waitingOnTelarOrg: Promise<number | null> };
    expect(await data.waitingOnTelarOrg).toBeNull();
    await act(async () => {
      wrap(<MemoryRouter><AdminNav counts={{ review: 2 }} later={{ review: data.waitingOnTelarOrg }} /></MemoryRouter>);
    });
    expect(screen.getByRole("link", { name: /To review/ }).textContent).toBe("To review(2)");
  });
});

describe("one call", () => {
  it("clears its timer when the service answers, and lets go of what the call holds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const dispose = vi.fn();
    const value = Object.assign({ ok: true as const }, { [Symbol.dispose as symbol]: dispose });
    expect(await callShowcase(envWith(service()), async () => value)).toMatchObject({ ok: true, value: { ok: true } });
    expect(vi.getTimerCount()).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("absorbs a failure that comes after the limit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    let fail: (e: Error) => void = () => {};
    const got = callShowcase(envWith(service()), () => new Promise((_, reject) => { fail = reject; }));
    await vi.advanceTimersByTimeAsync(SHOWCASE_LIMIT_MS);
    expect(await got).toEqual({ ok: false, reason: "unavailable" });
    fail(new Error("late"));
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("late");
  });
});

describe("the limit of a call", () => {
  it("is 15 seconds for the automatic picture, and 3 for every other change", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const s = service({ useAutomaticPicture: silent, setPicture: silent, approve: silent, decline: silent, setConsent: silent });
    const waits = async (fields: Record<string, string>, limit: number) => {
      let done: unknown;
      const answer = press("showcase", "proj1", fields, s).then((d) => { done = d; });
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(done, fields.intent).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await answer;
      expect(done).toMatchObject({ error: "unknown" });
    };
    await waits({ intent: "picture_automatic" }, 15_000);
    await waits({ intent: "picture_set", url: "https://example.org/b.jpg" }, SHOWCASE_LIMIT_MS);
    await waits({ intent: "approve", from: "pending", seen: "" }, SHOWCASE_LIMIT_MS);
    await waits({ intent: "decline", from: "pending", seen: "" }, SHOWCASE_LIMIT_MS);
    await waits({ intent: "consent_anonymous", from: "named" }, SHOWCASE_LIMIT_MS);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the record of a change in the service", () => {
  const entry = { adminId: ADMIN, action: "request_closed", subjectType: "telar_request", subjectRef: "req1" } as const;
  const ok: ServiceResult = { ok: true };

  it("a call with no answer leaves only requested, which the administrators page shows as not known", async () => {
    const down = service({ setTeachingStatus: async () => { throw new Error("private text"); } });
    expect(await press("telar", "req1", { intent: "close", from: "pending" }, down)).toMatchObject({ error: "unknown" });
    const rows = entries();
    expect(rows.map((r) => r.outcome)).toEqual(["requested"]);
    expect(rows[0].request_ref).toBeTruthy();
    const data = await run(administratorsLoader, { request: get("/admin/administrators"), context: ctx(service()), params: {} });
    wrap(<RouterProvider router={createMemoryRouter([{ path: "/", loader: () => data, Component: AdminAdministrators }])} />);
    expect(await screen.findByText("(result not known)")).toBeTruthy();
    expect(screen.queryByText("(failed)")).toBeNull();
    // The action and the id, and nothing the service holds.
    expect(JSON.stringify(rows)).not.toMatch(/Ana|example\.org|Maps|private/);
    expect(JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls])).not.toMatch(/Ana|private/);
  });

  it("writes requested before the call, done after it, and failed for a refusal", async () => {
    await withRecord(db, entry, async () => {
      expect(outcomes()).toEqual(["request_closed requested"]);
      return { ok: true, value: ok };
    });
    await withRecord(db, entry, async () => ({ ok: true, value: { ok: false, reason: "not_found" } }));
    // Without the binding there is nobody to ask, so nothing can have changed.
    await withRecord(db, entry, async () => ({ ok: false, reason: "absent" }));
    const rows = entries();
    expect(rows.map((e) => e.outcome)).toEqual(["requested", "done", "requested", "failed", "requested", "failed"]);
    expect(rows[1].request_ref).toBe(rows[0].request_ref);
    expect(rows[3].request_ref).toBe(rows[2].request_ref);
    expect(await listAdminActions(db)).toHaveLength(3);
  });

  it("names nobody when the latest change to the state has no known result", async () => {
    const s = service();
    const own = service();
    const lost = service({
      decline: async (...args) => { await own.decline(...args); throw new Error("lost"); },
      approve: async () => { throw new Error("down"); },
    });
    const by = async (state: string) => (await whoAnswered(db, { type: "showcase", ref: "proj1" }, state, { showcase_approved: "approved", showcase_declined: "rejected", showcase_taken_down: "rejected" }))?.by.name ?? null;
    await press("showcase", "proj1", { intent: "decline", from: "pending", seen: shown() }, s);
    expect(await by("rejected")).toBe("Beatriz Admin");
    // A later attempt that may have applied leaves the answer open, whatever state it leads to.
    await press("showcase", "proj1", { intent: "approve", from: "rejected", seen: shown() }, lost, SECOND);
    expect(await by("rejected")).toBeNull();
    await press("showcase", "proj1", { intent: "approve", from: "rejected", seen: shown() }, s, SECOND);
    expect(await by("approved")).toBe("Segundo Admin");
    // Taken down, and the answer was lost.
    expect(await press("showcase", "proj1", { intent: "decline", from: "approved", seen: shown() }, lost, SECOND)).toMatchObject({ error: "unknown" });
    expect(showcase[0].status).toBe("rejected");
    expect(await by("rejected")).toBeNull();
    await open("showcase", "proj1", s);
    expect(document.body.textContent).not.toContain("Declined by");
  });

  it("does not name an earlier administrator when a later change to the same state has no known result", async () => {
    const add = (admin: number, action: string, outcome: string, ref: string) =>
      memory.raw.exec(`INSERT INTO admin_actions (administrator_id, action, subject_type, subject_ref, outcome, request_ref, created_at)
        VALUES (${admin}, '${action}', 'showcase', 'proj1', '${outcome}', '${ref}', '2026-12-10T00:00:00Z')`);
    add(ADMIN, "showcase_declined", "requested", "a"); add(ADMIN, "showcase_declined", "done", "a");
    add(SECOND, "showcase_approved", "requested", "b"); add(SECOND, "showcase_taken_down", "requested", "c");
    setShowcase([project({ status: "rejected", reviewed_at: "2026-12-20T00:00:00Z" })]);
    await open("showcase", "proj1", service());
    expect(screen.getByText("Declined on Dec 20, 2026.")).toBeTruthy();
  });

  it("calls nothing for someone who is no longer an administrator", async () => {
    memory.raw.exec(`UPDATE users SET admin_since = NULL WHERE id = ${ADMIN}`);
    await expect(press("telar", "req1", { intent: "close", from: "pending" }, service())).rejects.toMatchObject({ status: 404 });
    await expect(press("showcase", "proj1", { intent: "approve" }, service(), null)).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual([]);
    expect(entries()).toEqual([]);
  });

  it("gives the result of a change whose second entry could not be written", async () => {
    memory.raw.exec("CREATE TRIGGER refuse_done BEFORE INSERT ON admin_actions WHEN NEW.outcome = 'done' BEGIN SELECT RAISE(ABORT, 'refused'); END");
    expect(await withRecord(db, entry, async () => ({ ok: true, value: ok }))).toEqual({ ok: true, value: ok });
    expect((await listAdminActions(db))[0].outcome).toBe("unknown");
  });
});


// The staging file is not part of every checkout of this code.
const root = path.resolve(__dirname, "..");
describe.skipIf(!existsSync(path.join(root, "wrangler.staging.jsonc")))("the staging build", () => {
  it("the staging build config carries the services and durable objects of wrangler.staging.jsonc", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "staging-config-"));
    try {
      mkdirSync(path.join(dir, "scripts"));
      mkdirSync(path.join(dir, "build/server"), { recursive: true });
      copyFileSync(path.join(root, "scripts/patch-staging-config.cjs"), path.join(dir, "scripts/patch-staging-config.cjs"));
      copyFileSync(path.join(root, "wrangler.staging.jsonc"), path.join(dir, "wrangler.staging.jsonc"));
      // What the build bakes in: the production service, and no durable objects.
      const built = path.join(dir, "build/server/wrangler.json");
      writeFileSync(built, JSON.stringify({ name: "x", services: [{ binding: "SHOWCASE", service: "telar-showcase", entrypoint: "ShowcaseAdmin" }] }));
      execFileSync(process.execPath, [path.join(dir, "scripts/patch-staging-config.cjs")]);

      const staging = JSON.parse(readFileSync(path.join(root, "wrangler.staging.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, ""));
      const patched = JSON.parse(readFileSync(built, "utf8"));
      expect(patched.services).toEqual(staging.services);
      expect(patched.durable_objects).toEqual(staging.durable_objects);
      expect(patched.services[0].service).toBe("telar-showcase-staging");
      expect(patched.durable_objects.bindings.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
