/**
 * A deletion of an account stops at the first answer that the account is
 * suspended, whatever the next answer would be.
 *
 * @version v1.6.0-beta
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const isSuspended = vi.fn<() => Promise<boolean>>();
const deleteProjectCascade = vi.fn(async (_db: unknown, _id: number) => []);
const notifyProjectDeleted = vi.fn(async (_env: unknown, _id: number) => true);
vi.mock("~/lib/account-state.server", () => ({ isSuspended: () => isSuspended() }));
vi.mock("~/lib/import.server", () => ({ deleteProjectCascade: (db: unknown, id: number) => deleteProjectCascade(db, id) }));
vi.mock("~/lib/course-membership.server", () => ({
  detachCourseChildren: async () => {},
  evictMembers: async () => [],
  notifyProjectDeleted: (env: unknown, id: number) => notifyProjectDeleted(env, id),
}));

import { deleteSoloSites } from "~/lib/solo-sites.server";

const db = { select: () => ({ from: () => ({ where: async () => [{ id: 1 }, { id: 2 }] }) }) };
const run = () => deleteSoloSites(db as never, {} as never, 7);
const deleted = () => deleteProjectCascade.mock.calls.map(([, id]) => id);
const told = () => notifyProjectDeleted.mock.calls.map(([, id]) => id);

beforeEach(() => vi.clearAllMocks());

describe("deleting a person's own sites", () => {
  it("returns every site, each told of its deletion, when the account stays in use", async () => {
    isSuspended.mockResolvedValue(false);
    expect(await run()).toEqual([1, 2]);
    expect(told()).toEqual([1, 2]);
  });

  it("tells a site already deleted when the deletion of the next one fails", async () => {
    isSuspended.mockResolvedValue(false);
    deleteProjectCascade.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("D1 unavailable"));
    await expect(run()).rejects.toThrow("D1 unavailable");
    expect(told()).toEqual([1]);
  });

  it("stops for good when the account is suspended and restored between two sites", async () => {
    isSuspended.mockResolvedValue(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await run()).toBeNull();
    expect(deleted()).toEqual([1]);
    expect(told()).toEqual([1]);
  });

  it("stops when the suspension comes with the last site", async () => {
    isSuspended.mockResolvedValue(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect(await run()).toBeNull();
    expect(told()).toEqual([1, 2]);
  });
});
