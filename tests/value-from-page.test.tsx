// @vitest-environment jsdom
/**
 * A settings field that starts from the page's value keeps a choice made as
 * soon as it is on the page, before React has run the effects of that first
 * render, and takes a new value from the page when the page gives one.
 *
 * The first cases render outside `act`, which would run those effects before
 * the choice is made.
 *
 * @version v1.6.0-beta
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

import { FieldWithHelp } from "~/components/features/config/FieldWithHelp";
import { SiteAddressField } from "~/components/features/config/SiteAddressField";
import { ThemeSwatches } from "~/components/features/config/ThemeSwatches";
import { ToggleField } from "~/components/features/config/ToggleField";

const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
afterEach(cleanup);

const valueIn = (root: HTMLElement) => (root.querySelector("[name]") as HTMLInputElement).value;
const themes = () => [
  { theme_id: "paisajes", name: "Paisajes", swatch_color: null },
  { theme_id: "austin", name: "Austin", swatch_color: null },
];
const options = [{ value: "en", label: "English" }, { value: "es", label: "Español" }];

const click = (element: Element | null): void => { element!.dispatchEvent(new MouseEvent("click", { bubbles: true })); };
const pick = (root: HTMLElement, value: string) => {
  const select = root.querySelector("select")!;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
};

/** Renders `field`, makes the choice as soon as it is on the page, and gives the value the form then holds. */
async function chooseAtOnce(field: ReactElement, choose: (root: HTMLElement) => void | Promise<void>): Promise<string> {
  const before = flags.IS_REACT_ACT_ENVIRONMENT;
  flags.IS_REACT_ACT_ENVIRONMENT = false;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    const onPage = new Promise<void>((resolve) => {
      new MutationObserver((_changes, observer) => { observer.disconnect(); resolve(); }).observe(host, { childList: true });
    });
    root.render(field);
    await onPage;
    await choose(host);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return valueIn(host);
  } finally {
    root.unmount();
    host.remove();
    flags.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

describe("a choice made as soon as the field is on the page", () => {
  it("is kept by a switch", async () => {
    const onChange = vi.fn();
    const held = await chooseAtOnce(<ToggleField label="Collection" name="collection_mode" checked onChange={onChange} />, (root) => click(root.querySelector('[role="switch"]')));
    expect(onChange.mock.calls).toEqual([["collection_mode", false]]);
    expect(held).toBe("false");
  });

  it("is kept by a list of options", async () => {
    const onChange = vi.fn();
    const held = await chooseAtOnce(<FieldWithHelp label="Language" name="lang" type="select" value="en" options={options} onChange={onChange} />, (root) => pick(root, "es"));
    expect(onChange.mock.calls).toEqual([["lang", "es"]]);
    expect(held).toBe("es");
  });

  it("is kept by the themes", async () => {
    const onChange = vi.fn();
    const held = await chooseAtOnce(<ThemeSwatches name="theme" value="paisajes" themes={themes()} onChange={onChange} />, (root) => click(root.querySelectorAll("button")[1]));
    expect(onChange.mock.calls).toEqual([["austin"]]);
    expect(held).toBe("austin");
  });

  it("is kept by an address, which takes several steps to change", async () => {
    const onChange = vi.fn();
    const shown = async (root: HTMLElement, selector: string) => {
      for (let i = 0; i < 50 && !root.querySelector(selector); i += 1) await Promise.resolve();
      return root.querySelector(selector) as HTMLElement;
    };
    const held = await chooseAtOnce(<SiteAddressField kind="baseurl" value="/old" canChange onChange={onChange} />, async (root) => {
      click(root.querySelector("button"));
      const box = (await shown(root, 'input[type="text"]')) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "/new");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      click(await shown(root, '[role="group"] button'));
    });
    expect(onChange.mock.calls).toEqual([["baseurl", "/new"]]);
    expect(held).toBe("/new");
  });
});

describe("a value the page gives again", () => {
  const cases: Array<[string, (value: string) => ReactElement, (root: HTMLElement) => void, [string, string, string]]> = [
    ["switch", (v) => <ToggleField label="Collection" name="f" checked={v === "true"} />, (root) => fireEvent.click(root.querySelector('[role="switch"]')!), ["true", "false", "false"]],
    ["list of options", (v) => <FieldWithHelp label="Language" name="f" type="select" value={v} options={options} />, (root) => fireEvent.change(root.querySelector("select")!, { target: { value: "es" } }), ["en", "es", "es"]],
    ["themes", (v) => <ThemeSwatches name="f" value={v} themes={themes()} />, (root) => fireEvent.click(root.querySelectorAll("button")[1]), ["paisajes", "austin", "austin"]],
  ];
  for (const [what, field, choose, [given, chosen, next]] of cases) {
    it(`leaves the choice in place in the ${what} while it is the same, and is taken when it is new`, () => {
      const { container, rerender } = render(field(given));
      choose(container);
      rerender(field(given));
      expect(valueIn(container)).toBe(chosen);
      rerender(field(next));
      expect(valueIn(container)).toBe(next);
      rerender(field(given));
      expect(valueIn(container)).toBe(given);
    });
  }
});
