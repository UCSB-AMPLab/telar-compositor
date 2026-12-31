// @vitest-environment jsdom
/**
 * The administrator area's tabs on a narrow screen: the current one is
 * brought into view, and one already in view leaves them where they are.
 *
 * @version v1.6.0-beta
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AdminNav } from "~/components/layout/AdminNav";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Renders the tabs in a view 390 wide, with the current one at `left`. */
function scrolledTo(path: string, left: number): number {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.tagName === "NAV" ? new DOMRect(0, 0, 390, 40) : new DOMRect(left, 0, 100, 40);
  });
  render(<MemoryRouter initialEntries={[path]}><AdminNav /></MemoryRouter>);
  return screen.getByRole("navigation").scrollLeft;
}

describe("AdminNav on a narrow screen", () => {
  it("centers a current tab that is out of view", () => {
    expect(scrolledTo("/admin/statistics", 420)).toBe(275);
  });

  it("does not move when the current tab is in view", () => {
    expect(scrolledTo("/admin/people", 200)).toBe(0);
  });
});
