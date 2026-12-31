// @vitest-environment jsdom

/**
 * The account menu offers Administration to administrators only. The flag the
 * menu reads comes from the signed-in shell's loader, which sets it from the
 * database row.
 *
 * @version v1.6.0-beta
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Header } from "../app/components/layout/Header";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

vi.mock("react-router", async () => {
  const actual = await vi.importActual<typeof import("react-router")>("react-router");
  return {
    ...actual,
    useRouteLoaderData: () => ({ activeProjectShared: false }),
    Form: ({ children, ...rest }: { children: React.ReactNode }) => <form {...rest}>{children}</form>,
  };
});

vi.mock("~/hooks/use-collaboration", () => ({
  useCollaborationContext: () => ({ connectionStatus: "connected", isPublishing: false, isUpgrading: false }),
}));
vi.mock("~/components/ui/PresenceBar", () => ({ PresenceBar: () => null }));
vi.mock("~/components/ui/ConnectionPill", () => ({ ConnectionPill: () => null }));
vi.mock("~/components/features/site-status/SiteStatusPill", () => ({ SiteStatusPill: () => null }));
vi.mock("~/hooks/use-toast", () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("~/hooks/use-role", () => ({ useRole: () => "convenor", useIsConvenor: () => true }));

const base = { github_id: 1, github_login: "someone", github_name: "Some One", github_email: null };

function openMenu(user: Parameters<typeof Header>[0]["user"]) {
  render(
    <MemoryRouter>
      <Header user={user} hasProject={true} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "user_menu_aria" }));
}

describe("the account menu", () => {
  it("shows Administration, linked to /admin, to an administrator", () => {
    openMenu({ ...base, administrator: true });
    const link = screen.getByRole("link", { name: "user_menu.administration" });
    expect(link.getAttribute("href")).toBe("/admin");
  });

  it("shows Administration to no one else", () => {
    openMenu({ ...base, administrator: false });
    expect(screen.queryByText("user_menu.administration")).toBeNull();
  });

  it("shows Administration to no one when the shell loader sent no flag", () => {
    openMenu(base);
    expect(screen.queryByText("user_menu.administration")).toBeNull();
  });
});
