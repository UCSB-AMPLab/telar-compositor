// @vitest-environment jsdom

/**
 * The application form's accessibility: each field's name is its label alone,
 * hints and errors are tied to the field by description once each, required
 * fields say so, a refused submission puts focus on the first field to
 * correct, and the submit button stays enabled so that it keeps focus while
 * the form is sent.
 *
 * @version v1.6.0-beta
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createRoutesStub } from "react-router";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}:${JSON.stringify(opts)}` : key),
  }),
}));
vi.mock("~/middleware/auth.server", () => ({ userContext: Symbol("userContext") }));
vi.mock("~/i18n/i18next.server", () => ({ getLocale: vi.fn(async () => "en") }));

import ApplyPage from "../app/routes/_app.apply";

afterEach(cleanup);

function mount(answer: () => unknown) {
  const Stub = createRoutesStub([
    {
      path: "/apply",
      Component: ApplyPage as never,
      loader: () => ({ mode: "form", login: "tester", defaults: { name: "", email: "" } }),
      action: answer as never,
    },
  ]);
  return render(<Stub initialEntries={["/apply"]} />);
}

const refused = () => ({
  errors: { email: "invalid", plan: "required" },
  values: { name: "Ana", email: "nope", institution: "", plan: "", starts: "" },
  reason: null,
});

describe("the application form", () => {
  it("names each field by its label alone, and ties hints and errors by description once each", async () => {
    mount(refused);
    const name = await screen.findByLabelText("apply.name_label");
    fireEvent.click(screen.getByText("apply.submit"));
    const email = await screen.findByLabelText("apply.email_label");
    await waitFor(() => expect(email.getAttribute("aria-invalid")).toBe("true"));
    expect(email.getAttribute("aria-describedby")).toBe("apply-email-hint apply-email-error");
    expect(document.getElementById("apply-email-hint")?.textContent).toBe("apply.email_hint");
    expect(document.getElementById("apply-email-error")?.textContent).toBe('apply.error_invalid_email');
    // The hint is not inside the label.
    expect(document.querySelector('label[for="apply-email"]')?.textContent).toBe("apply.email_label");
    const plan = screen.getByLabelText("apply.plan_label");
    expect(plan.getAttribute("aria-describedby")).toBe("apply-plan-hint apply-plan-error");
    // A field with neither has no description.
    expect(screen.getByLabelText("apply.starts_label").hasAttribute("aria-describedby")).toBe(false);
    expect(name.getAttribute("aria-required")).toBe("true");
    expect(email.getAttribute("aria-required")).toBe("true");
    expect(plan.getAttribute("aria-required")).toBe("true");
    expect(screen.getByLabelText("apply.institution_label").hasAttribute("aria-required")).toBe(false);
  });

  it("moves focus to the first field with an error after a refused submission", async () => {
    mount(refused);
    await screen.findByLabelText("apply.name_label");
    fireEvent.click(screen.getByText("apply.submit"));
    await waitFor(() => expect(document.activeElement?.id).toBe("apply-email"));
  });

  it("keeps the submit button enabled while sending", async () => {
    let release: (v: unknown) => void = () => {};
    const calls = vi.fn();
    mount(() => {
      calls();
      return new Promise((resolve) => { release = resolve; });
    });
    const button = (await screen.findByText("apply.submit")) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(calls).toHaveBeenCalledTimes(1);
    release(refused());
  });
});
