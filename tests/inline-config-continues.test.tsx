// @vitest-environment jsdom
/**
 * Saving the settings form at the end of an import, inside a real data router.
 * The wizard answers a save by submitting its own check, so a save reported
 * while the form renders starts another render, which reports it again, and the
 * check never goes out. The mocked-fetcher tests cannot show that repetition.
 *
 * @version v1.5.8-beta
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { createMemoryRouter, RouterProvider, useFetcher } from "react-router";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { InlineConfig } from "~/components/features/onboarding/InlineConfig";

let reported = 0;
let intents: string[] = [];
// A form that reports without end would use up the worker's memory.
const MOST_REPORTS = 10;

function Wizard() {
  const check = useFetcher();
  return (
    <InlineConfig
      configFields={{ title: "A title", lang: "en" }}
      projectId={9}
      themes={[]}
      onSaved={() => {
        reported += 1;
        if (reported > MOST_REPORTS) return;
        check.submit({ intent: "check-site-config" }, { method: "post", action: "/onboarding" });
      }}
    />
  );
}

function mount() {
  const router = createMemoryRouter(
    [
      {
        path: "/onboarding",
        element: <Wizard />,
        loader: () => [],
        action: async ({ request }) => {
          const intent = String((await request.formData()).get("intent"));
          intents.push(intent);
          return intent === "save_config" ? { saved: true } : { ok: true, intent };
        },
      },
    ],
    { initialEntries: ["/onboarding"] },
  );
  render(<RouterProvider router={router} />);
}

beforeEach(() => {
  reported = 0;
  intents = [];
});

describe("saving the settings form in a real router", () => {
  it("reports the save once, and the wizard's check goes out", async () => {
    mount();
    fireEvent.click(await screen.findByText("inline_config.save"));
    await waitFor(() => expect(intents).toContain("check-site-config"));
    // Time for a repeated report to show.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reported).toBe(1);
    expect(intents).toEqual(["save_config", "check-site-config"]);
  });

  it("reports a second save too", async () => {
    mount();
    fireEvent.click(await screen.findByText("inline_config.save"));
    await waitFor(() => expect(reported).toBe(1));
    await waitFor(() => expect(intents).toHaveLength(2));
    fireEvent.click(screen.getByText("inline_config.save"));
    await waitFor(() => expect(reported).toBe(2));
  });
});
