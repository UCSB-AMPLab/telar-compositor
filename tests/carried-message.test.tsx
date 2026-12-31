// @vitest-environment jsdom
/**
 * The message for a person who loses the site they have open is shown on the
 * page they are sent to, once.
 *
 * @version v1.6.0-beta
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, createRoutesStub } from "react-router";

vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

import { CarriedMessage } from "~/components/features/collaboration/CarriedMessage";
import { ToastProvider, useToast } from "~/hooks/use-toast";
import { carryMessage } from "~/lib/carried-message";

function Sender() {
  const { showToast } = useToast();
  return (
    <>
      <button type="button" onClick={() => showToast({ message: "from a page", type: "info" })}>send</button>
      <Link to="/signin">out</Link>
    </>
  );
}
const page = () => render(<ToastProvider><CarriedMessage /></ToastProvider>);

beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("a message carried to the next page", () => {
  it.each(["project_deleted_ws_toast", "removed_from_project_ws_toast"] as const)("shows %s once", (key) => {
    carryMessage(key);
    const first = page();
    expect(screen.getByRole("alert").textContent).toContain(key);
    first.unmount();
    page();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows nothing when none was left, or what is there is not one", () => {
    for (const held of [null, "not json", "{}", JSON.stringify({ key: "danger_zone", at: Date.now() })]) {
      if (held !== null) sessionStorage.setItem("carried_message", held);
      const shown = page();
      expect(screen.queryByRole("alert")).toBeNull();
      shown.unmount();
    }
  });

  it("drops it on the sign-in page", () => {
    carryMessage("removed_from_project_ws_toast");
    window.history.replaceState(null, "", "/signin?reason=suspended");
    const signin = page();
    expect(screen.queryByRole("alert")).toBeNull();
    signin.unmount();
    window.history.replaceState(null, "", "/dashboard");
    page();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("has its one stack in the outermost layout, around every page", async () => {
    const { default: App } = await import("~/root");
    carryMessage("project_deleted_ws_toast");
    const Stub = createRoutesStub([{ path: "/", Component: App, children: [{ index: true, Component: Sender }, { path: "signin", Component: () => <Link to="/">in</Link> }] }]);
    render(<Stub />);
    expect((await screen.findByRole("alert")).textContent).toContain("project_deleted_ws_toast");
    fireEvent.click(screen.getByText("send"));
    expect(screen.getByRole("status").textContent).toContain("from a page");

    // Signing out keeps the document, and nothing said to one person stays.
    fireEvent.click(screen.getByText("out"));
    fireEvent.click(await screen.findByText("in"));
    await screen.findByText("send");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("drops a message left more than a minute ago", () => {
    vi.useFakeTimers();
    carryMessage("removed_from_project_ws_toast");
    vi.advanceTimersByTime(61_000);
    page();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
