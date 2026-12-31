// @vitest-environment jsdom
/**
 * What a page cannot write while its document has not arrived, checked by
 * trying to write it: the Markdown editor's commands, toolbar and paste, the
 * Settings save, a dialog left open over a replaced document, the homepage's
 * story order, the glossary, the onboarding settings and the delete buttons.
 *
 * Each case renders the real component over a real Y.Doc and a provider whose
 * sync the test controls. The collaboration context is the only thing mocked.
 *
 * @version v1.6.0-beta
 */

import React, { useState } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { createRoutesStub, useActionData, useLoaderData } from "react-router";
import { EditorView } from "@codemirror/view";
import * as Y from "yjs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}));

const collab = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  dragEnd: null as null | ((event: unknown) => void),
  ops: null as unknown,
}));
vi.mock("~/hooks/use-collaboration", () => ({ useCollaborationContext: () => collab.current }));
vi.mock("~/hooks/use-structural-ops", () => ({ useStructuralOps: () => collab.ops }));
vi.mock("~/hooks/use-role", () => ({ useIsConvenor: () => true }));
vi.mock("~/hooks/use-toast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("~/lib/use-iiif-thumbnail", () => ({ useIiifThumbnail: () => null }));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...original,
    DndContext: (props: { onDragEnd: (event: unknown) => void; children: React.ReactNode }) => {
      collab.dragEnd = props.onDragEnd;
      return <>{props.children}</>;
    },
  };
});
vi.mock("~/components/features/glossary/GlossaryPreviewPane", () => ({ GlossaryPreviewPane: () => null }));
vi.mock("~/components/features/glossary/UsedInPanel", () => ({ UsedInPanel: () => null }));
vi.mock("~/middleware/auth.server", () => ({ userContext: Symbol("userContext") }));
vi.mock("~/lib/db.server", () => ({ getDb: vi.fn() }));
vi.mock("~/lib/active-project.server", () => ({ resolveActiveProjectFromRequest: vi.fn() }));
vi.mock("~/lib/glossary-kinds.server", () => ({ readGlossaryKinds: vi.fn() }));

import ConfigPage from "~/routes/_app.config";
import GlossaryPage from "~/routes/_app.glossary";
import PagesPage from "~/routes/_app.pages";
import { HomepageEditor } from "~/components/features/pages/HomepageEditor";
import { InlineConfig } from "~/components/features/onboarding/InlineConfig";
import { StepSidebar } from "~/components/features/editor/StepSidebar";
import { StagePanels } from "~/components/features/editor/StagePanels";
import { stageGeometryOf } from "~/hooks/use-stage-geometry";
import { ObjectPickerDialog } from "~/components/features/editor/ObjectPickerDialog";
import { MarkdownEditor } from "~/components/ui/MarkdownEditor";
import { insertMarkdownWrap } from "~/components/ui/markdown-editor/commands";
import { useStepPageWrites } from "~/hooks/use-step-page-writes";
import { repairConfigThroughDocument } from "~/lib/config-repair.server";

// ---------------------------------------------------------------------------
// The document and its provider
// ---------------------------------------------------------------------------

function makeProvider() {
  const provider = new EventEmitter() as EventEmitter & { synced: boolean; awareness: unknown };
  provider.setMaxListeners(50);
  provider.synced = false;
  provider.awareness = {
    getLocalState: () => null,
    setLocalStateField: () => {},
    getStates: () => new Map(),
    on: () => {},
    off: () => {},
  };
  return provider;
}
type Provider = ReturnType<typeof makeProvider>;

function setCollab(doc: Y.Doc | null, provider: Provider | null) {
  collab.current = {
    ydoc: doc,
    provider,
    connectionStatus: "connecting",
    isPublishing: false,
    remoteCollaborators: [],
    lastEditorByField: new Map(),
    undoManager: null,
  };
}

const sync = (provider: Provider) =>
  act(() => {
    provider.synced = true;
    provider.emit("sync", true);
  });

afterEach(() => {
  cleanup();
  collab.current = {};
  collab.dragEnd = null;
  collab.ops = null;
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

// ---------------------------------------------------------------------------
// 1. A locked Markdown editor takes no local change
// ---------------------------------------------------------------------------

describe("a locked Markdown editor", () => {
  const viewOf = () => EditorView.findFromDOM(document.querySelector(".cm-editor") as HTMLElement)!;

  async function mountBound() {
    const doc = new Y.Doc();
    const yText = doc.getText("body");
    yText.insert(0, "hello world");
    const provider = makeProvider();
    setCollab(doc, provider);
    const Stub = createRoutesStub([
      { path: "/", Component: () => <MarkdownEditor initialValue="hello world" fieldName="body" projectId={1} yText={yText} alwaysShowToolbar /> },
    ]);
    render(<Stub initialEntries={["/"]} />);
    await act(async () => {});
    return { doc, yText, provider };
  }

  const press = (view: EditorView, init: KeyboardEventInit) =>
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));

  it("refuses a shortcut, a command, the toolbar and a paste, keeps the document's own text, and works once unlocked", async () => {
    const { yText, provider } = await mountBound();
    const view = viewOf();
    view.dispatch({ selection: { anchor: 0, head: 5 } });

    press(view, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });
    insertMarkdownWrap(view, "**");
    const bold = screen.getByTitle("toolbar.bold");
    expect(bold.matches(":disabled")).toBe(true);
    fireEvent.click(bold);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: (type: string) => (type === "text/html" ? "<p><strong>pasted</strong></p>" : "pasted") },
    });
    view.contentDOM.dispatchEvent(paste);
    await settle();

    expect(view.state.doc.toString()).toBe("hello world");
    expect(yText.toString()).toBe("hello world");

    // A change from another client still shows.
    act(() => { yText.insert(11, " again"); });
    expect(view.state.doc.toString()).toBe("hello world again");

    sync(provider);
    expect(bold.matches(":disabled")).toBe(false);
    insertMarkdownWrap(view, "**");
    expect(yText.toString()).toBe("**hello** world again");
  });

  it("refuses a paste made while locked, though its conversion ends after the document arrives", async () => {
    const { yText, provider } = await mountBound();
    const view = viewOf();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: (type: string) => (type === "text/html" ? "<p><strong>pasted</strong></p>" : "pasted") },
    });
    view.contentDOM.dispatchEvent(paste);
    sync(provider);
    await settle();
    expect(paste.defaultPrevented).toBe(true);
    expect(yText.toString()).toBe("hello world");
  });

  it("keeps the same view, its focus and its selection when the document arrives", async () => {
    const { provider } = await mountBound();
    const view = viewOf();
    view.dispatch({ selection: { anchor: 2, head: 7 } });
    view.focus();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.readOnly).toBe(true);

    sync(provider);

    expect(viewOf()).toBe(view);
    expect(view.state.readOnly).toBe(false);
    expect(document.activeElement).toBe(view.contentDOM);
    expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([2, 7]);
  });

  it("sends nothing to the route from a read-only editor with no Y.Text, and does once it opens", async () => {
    setCollab(null, null);
    const actions: string[] = [];
    let open!: () => void;
    function Host() {
      const [readOnly, setReadOnly] = useState(true);
      open = () => setReadOnly(false);
      return <MarkdownEditor initialValue="hello world" fieldName="body" projectId={1} readOnly={readOnly} debounceMs={10} alwaysShowToolbar />;
    }
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: Host,
        action: async ({ request }: { request: Request }) => {
          actions.push(String((await request.formData()).get("value")));
          return { ok: true };
        },
      },
      { path: "/dashboard", action: async ({ request }: { request: Request }) => {
        actions.push(String((await request.formData()).get("value")));
        return { ok: true };
      } },
    ]);
    render(<Stub initialEntries={["/"]} />);
    await act(async () => {});
    const view = viewOf();
    view.dispatch({ selection: { anchor: 0, head: 5 } });

    press(view, { key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });
    insertMarkdownWrap(view, "**");
    await settle();
    expect(actions).toEqual([]);
    expect(view.state.doc.toString()).toBe("hello world");

    act(() => open());
    insertMarkdownWrap(view, "**");
    await settle();
    expect(actions).toEqual(["**hello** world"]);
  });
});

// ---------------------------------------------------------------------------
// 2. The Settings save is mirrored once, into the document it was sent under
// ---------------------------------------------------------------------------

describe("the settings save", () => {
  const configData = {
    hasProject: true,
    userRole: "convenor",
    config: { title: "Site", description: "", author: "", email: "", lang: "en", theme: "", url: "", baseurl: "", logo: "", story_key: "" },
    themes: [],
    course: null,
  };

  it("is mirrored once into the document it was submitted under, never into a replacement", async () => {
    const first = new Y.Doc();
    const firstProvider = makeProvider();
    setCollab(first, firstProvider);
    let rerender!: () => void;
    function Page() {
      const [, bump] = useState(0);
      rerender = () => bump((n) => n + 1);
      const Route = ConfigPage as unknown as React.ComponentType<{ loaderData: unknown; actionData: unknown }>;
      return <Route loaderData={useLoaderData()} actionData={useActionData()} />;
    }
    const Stub = createRoutesStub([
      {
        path: "/config",
        Component: Page,
        loader: () => configData,
        // A peer changes the language while the save is on its way.
        action: async () => {
          first.getMap<unknown>("config").set("lang", "from-peer");
          return { saved: true };
        },
      },
    ]);
    render(<Stub initialEntries={["/config"]} />);
    const save = (await screen.findByText("save")).closest("button") as HTMLButtonElement;
    sync(firstProvider);
    // The form opens once the page has seen the document arrive.
    await waitFor(() => expect(save.matches(":disabled")).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(first.getMap<unknown>("config").get("lang")).toBe("en"));
    expect(String(first.getMap<unknown>("config").get("title"))).toBe("Site");

    // The same answer is not mirrored again.
    first.getMap<unknown>("config").set("lang", "from-peer-again");
    act(() => rerender());
    expect(first.getMap<unknown>("config").get("lang")).toBe("from-peer-again");

    // A replacement document, not yet synced, keeps what it holds.
    const second = new Y.Doc();
    second.getMap<unknown>("config").set("lang", "es");
    setCollab(second, makeProvider());
    act(() => rerender());
    await act(async () => {});
    const config = second.getMap<unknown>("config");
    expect([config.get("lang"), config.get("title"), config.get("url"), config.has("include_demo_content")]).toEqual(["es", undefined, undefined, false]);
  });
});

describe("a settings field changed while the save is on its way", () => {
  it("keeps the newer value", async () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const configData = {
      hasProject: true, userRole: "convenor", themes: [], course: null,
      config: { title: "Site", description: "", author: "", email: "", lang: "en", theme: "", url: "", baseurl: "", logo: "", story_key: "", collection_mode: true },
    };
    function Page() {
      const Route = ConfigPage as unknown as React.ComponentType<{ loaderData: unknown; actionData: unknown }>;
      return <Route loaderData={useLoaderData()} actionData={useActionData()} />;
    }
    const Stub = createRoutesStub([{
      path: "/config", Component: Page, loader: () => configData,
      action: async () => { await answered; return { saved: true }; },
    }]);
    const { container } = render(<Stub initialEntries={["/config"]} />);
    const save = (await screen.findByText("save")).closest("button") as HTMLButtonElement;
    sync(provider);
    const config = doc.getMap<unknown>("config");
    const field = () => container.querySelector('input[name="collection_mode"]') as HTMLInputElement;
    expect(field().value).toBe("true");
    // The form opens once the page has seen the document arrive.
    await waitFor(() => expect(save.matches(":disabled")).toBe(false));
    fireEvent.click(save);
    fireEvent.click(field().parentElement!.querySelector('[role="switch"]')!);
    expect(field().value).toBe("false");
    await act(async () => { answer(); });
    await waitFor(() => expect(config.get("lang")).toBe("en"));
    expect(config.get("collection_mode")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. A dialog left open over a replaced document writes nothing
// ---------------------------------------------------------------------------

describe("the story editor's writes while the document is awaited", () => {
  function mountWrites() {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const row = { id: 5, step_number: 1, object_id: "mapa", _tempId: null, _yMap: null };
    const spies = { submitCapture: vi.fn(), submitChangeObject: vi.fn(), submitSetPage: vi.fn() };
    const hook = renderHook(() =>
      useStepPageWrites({
        useYjs: false, ydoc: doc, ops: null, storyYMap: null, stepsArray: null,
        sidebarSteps: [row] as never, activeStep: row as never, activeStepIndex: 1, isStepZero: false,
        selectionKey: "k", sourceKeyForObject: () => "src", onSelectStep: () => {}, ...spies,
      }),
    );
    return { hook, provider, spies };
  }

  it("refuses change-object, set-page and a capture until the document has arrived", () => {
    const { hook, provider, spies } = mountWrites();
    const key = "id:5";
    const session = { selectionKey: "k", targetKey: key, objectId: "mapa", sourceKey: "src" };
    const binding = { ...session };
    act(() => {
      hook.result.current.handleChangeObject("other");
      hook.result.current.handleChoosePage(2, session);
      hook.result.current.handleCapturePosition({ x: 1, y: 1, zoom: 1, page: "1" }, binding);
    });
    expect(spies.submitChangeObject).not.toHaveBeenCalled();
    expect(spies.submitSetPage).not.toHaveBeenCalled();
    expect(spies.submitCapture).not.toHaveBeenCalled();

    sync(provider);
    act(() => { hook.result.current.handleChangeObject("other"); });
    expect(spies.submitChangeObject).toHaveBeenCalledWith({ intent: "change-object", stepId: "5", objectId: "other" });
  });

  it("disables the object picker's choices while the document is awaited", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const onSelect = vi.fn();
    render(
      <ObjectPickerDialog
        open
        onClose={() => {}}
        onSelect={onSelect}
        objects={[{ id: 1, object_id: "mapa", title: "Mapa", thumbnail: null, image_available: false, source_url: null } as never]}
        currentObjectId={null}
        siteBaseUrl={null}
      />,
    );
    const choice = screen.getByText("Mapa").closest("button") as HTMLButtonElement;
    expect(choice.disabled).toBe(true);
    fireEvent.click(choice);
    expect(onSelect).not.toHaveBeenCalled();
    sync(provider);
    expect(choice.disabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. The homepage shows the document's story order and moves by story
// ---------------------------------------------------------------------------

describe("the homepage's story order", () => {
  function doc3() {
    const doc = new Y.Doc();
    const config = doc.getMap<unknown>("config");
    const landing = new Y.Map<unknown>();
    for (const key of ["welcome_body", "stories_heading", "stories_intro", "objects_heading", "objects_intro"]) landing.set(key, new Y.Text(""));
    config.set("landing", landing);
    config.set("title", new Y.Text("T"));
    config.set("description", new Y.Text("D"));
    const stories = doc.getArray<Y.Map<unknown>>("stories");
    for (const id of [1, 2, 3]) {
      const story = new Y.Map<unknown>();
      story.set("_id", id);
      story.set("story_id", `s${id}`);
      story.set("order_key", `a${id}`);
      stories.push([story]);
    }
    return doc;
  }
  const data = {
    project: { id: 42, github_pages_url: null, last_synced_at: null },
    config: { lang: "en", title: "T", description: "D", featured_count: 4 },
    landing: { welcome_body: null, stories_heading: null, stories_intro: null, objects_heading: null, objects_intro: null },
    stories: [1, 2, 3].map((id) => ({ id, story_id: `s${id}`, title: `Story ${id}`, subtitle: null, byline: null, private: false, draft: false, updated_at: null })),
    storyStepCounts: {}, storyCoverMap: {}, objects: [], siteBaseUrl: null,
  };
  const shown = () => screen.getAllByText(/^Story \d$/).map((el) => el.textContent);
  const orderOf = (doc: Y.Doc) =>
    doc.getArray<Y.Map<unknown>>("stories").toArray()
      .sort((a, b) => String(a.get("order_key")).localeCompare(String(b.get("order_key"))))
      .map((m) => m.get("story_id"));

  it("shows another tab's move, and a drag moves the story that was dragged", async () => {
    const doc = doc3();
    const provider = makeProvider();
    setCollab(doc, provider);
    const Stub = createRoutesStub([{ path: "/pages", Component: () => <HomepageEditor data={data as never} /> }]);
    render(<Stub initialEntries={["/pages"]} />);
    await screen.findByText("preview.stories_heading");
    sync(provider);
    // Another tab moves the third story to the front.
    act(() => { doc.getArray<Y.Map<unknown>>("stories").get(2).set("order_key", "a0"); });
    expect(shown()).toEqual(["Story 3", "Story 1", "Story 2"]);

    await act(async () => { collab.dragEnd!({ active: { id: 1 }, over: { id: 2 } }); });

    expect(orderOf(doc)).toEqual(["s3", "s2", "s1"]);
    expect(shown()).toEqual(["Story 3", "Story 2", "Story 1"]);
  });

  it("moves the dragged story when an unsaved one has the same Story ID", async () => {
    const doc = doc3();
    const provider = makeProvider();
    setCollab(doc, provider);
    const Stub = createRoutesStub([{ path: "/pages", Component: () => <HomepageEditor data={data as never} /> }]);
    render(<Stub initialEntries={["/pages"]} />);
    await screen.findByText("preview.stories_heading");
    sync(provider);
    const twin = new Y.Map<unknown>();
    act(() => {
      twin.set("_id", null);
      twin.set("story_id", "s1");
      twin.set("order_key", "a0");
      doc.getArray<Y.Map<unknown>>("stories").push([twin]);
    });

    await act(async () => { collab.dragEnd!({ active: { id: 1 }, over: { id: 2 } }); });

    expect(twin.get("order_key")).toBe("a0");
    expect(shown()).toEqual(["Story 2", "Story 1", "Story 3"]);
  });

  it("keeps the place of a story whose ID has changed, and moves it", async () => {
    const doc = doc3();
    const provider = makeProvider();
    setCollab(doc, provider);
    const Stub = createRoutesStub([{ path: "/pages", Component: () => <HomepageEditor data={data as never} /> }]);
    render(<Stub initialEntries={["/pages"]} />);
    await screen.findByText("preview.stories_heading");
    sync(provider);
    act(() => { doc.getArray<Y.Map<unknown>>("stories").get(0).set("story_id", "renamed"); });
    expect(shown()).toEqual(["Story 1", "Story 2", "Story 3"]);

    await act(async () => { collab.dragEnd!({ active: { id: 1 }, over: { id: 2 } }); });

    expect(orderOf(doc)).toEqual(["s2", "renamed", "s3"]);
    expect(shown()).toEqual(["Story 2", "Story 1", "Story 3"]);
  });
});

// ---------------------------------------------------------------------------
// 5. The glossary waits for its document
// ---------------------------------------------------------------------------

describe("the glossary before its document has arrived", () => {
  it("says it is loading, creates nothing, and lists the terms once they arrive", async () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const ops = { addGlossaryTerm: vi.fn(), addGlossaryTermWithId: vi.fn(), deleteGlossaryTerm: vi.fn() };
    collab.ops = ops;
    const loaderData = { project: { id: 1 }, currentUserId: 1, userRole: "convenor", memberIds: [1], theme: null, glossaryKinds: [], storedGlossaryKinds: null };
    const Stub = createRoutesStub([{ path: "/", Component: () => { const Page = GlossaryPage as unknown as React.ComponentType<{ loaderData: unknown }>; return <Page loaderData={loaderData} />; } }]);
    render(<Stub initialEntries={["/"]} />);

    expect(await screen.findByText("loading_document")).toBeTruthy();
    expect(screen.queryByText("empty_title")).toBeNull();
    expect(screen.queryByText("empty_cta")).toBeNull();

    act(() => {
      const term = new Y.Map<unknown>();
      term.set("_id", 1);
      term.set("term_id", "mita");
      term.set("title", new Y.Text("Mita"));
      term.set("definition", new Y.Text(""));
      term.set("kind", "");
      doc.getArray<Y.Map<unknown>>("glossary").push([term]);
    });
    const add = screen.getByText("new_term_button") as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(ops.addGlossaryTerm).not.toHaveBeenCalled();
    expect((screen.getByLabelText("delete_term") as HTMLButtonElement).disabled).toBe(true);

    sync(provider);
    expect(screen.queryByText("loading_document")).toBeNull();
    expect(screen.getByText("Mita")).toBeTruthy();
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    expect(ops.addGlossaryTerm).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 5b. Pages offers an import only once the document says there are no pages
// ---------------------------------------------------------------------------

describe("the offer to import the repository's pages", () => {
  it("waits for the document: none is made while it loads, and one is once it arrives empty", async () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    collab.ops = { canDelete: () => true };
    const scan = vi.fn(() => ({ ok: true, intent: "scan-repo-pages", pages: [{ slug: "about", title: "About" }], warnings: [] }));
    const project = { id: 42, github_pages_url: null, last_synced_at: null };
    const landingData = {
      project,
      config: { lang: "en", title: "T", description: "D", featured_count: 4 },
      landing: { welcome_body: null, stories_heading: null, stories_intro: null, objects_heading: null, objects_intro: null },
      stories: [], storyStepCounts: {}, storyCoverMap: {}, objects: [], siteBaseUrl: null,
    };
    const loaderData = { project, pages: [], currentUserId: 1, userRole: "convenor", members: [], landingData };
    const Page = PagesPage as unknown as React.ComponentType<{ loaderData: unknown }>;
    const Stub = createRoutesStub([{ path: "/pages", action: scan, Component: () => <Page loaderData={loaderData} /> }]);
    render(<Stub initialEntries={["/pages"]} />);
    await settle();
    expect(scan).not.toHaveBeenCalled();
    expect(screen.queryByText("About")).toBeNull();

    sync(provider);
    expect(await screen.findByText("About")).toBeTruthy();
    expect(scan).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 6. The onboarding settings say a save failed
// ---------------------------------------------------------------------------

describe("the onboarding settings", () => {
  it("shows the failure, keeps what was typed, and clears it on the next submit", async () => {
    let answer: () => Promise<unknown> = async () => ({ saved: false, error: "unreachable" });
    const onSaved = vi.fn();
    const Stub = createRoutesStub([
      { path: "/", Component: () => <InlineConfig configFields={{ title: "Site" }} projectId={1} themes={[]} onSaved={onSaved} /> },
      { path: "/onboarding", action: () => answer() },
    ]);
    render(<Stub initialEntries={["/"]} />);
    const title = (await screen.findByDisplayValue("Site")) as HTMLInputElement;
    fireEvent.change(title, { target: { value: "Typed title" } });
    fireEvent.click(screen.getByText("inline_config.save"));

    expect((await screen.findByRole("alert")).textContent).toBe("step_done.continue_failed");
    expect(title.value).toBe("Typed title");
    expect(onSaved).not.toHaveBeenCalled();

    let release!: (value: unknown) => void;
    answer = () => new Promise((resolve) => { release = resolve; });
    fireEvent.click(screen.getByText("inline_config.save"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await act(async () => { release({ saved: true }); });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("asks the object to write all of the settings or none of them, and the other callers do not", async () => {
    const bodies: unknown[] = [];
    const env = {
      SESSION_SECRET: "secret",
      COLLABORATION: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (request: Request) => {
            bodies.push(await request.json());
            return Response.json({ applied: { config: 1 }, declined: [], diagnostics: [] });
          },
        }),
      },
    };
    await repairConfigThroughDocument(env as never, 1, { title: "T" }, { allOrNothing: true });
    await repairConfigThroughDocument(env as never, 1, { title: "T" });
    expect(bodies).toEqual([
      { config: [{ key: "title", value: "T" }], allOrNothing: true },
      { config: [{ key: "title", value: "T" }] },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 7. The delete buttons say the document is loading
// ---------------------------------------------------------------------------

describe("the delete buttons while the document is awaited", () => {
  it("name the loading document on a step's delete button, and the usual reason after", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    render(
      <StepSidebar
        steps={[{ id: 1, step_number: 1, question: "Q1", object_id: null, _tempId: null } as never]}
        storyTitle="Story"
        activeStepIndex={1}
        onStepSelect={() => {}}
        onReorderSteps={() => {}}
        onAddStep={() => {}}
        onAddSectionCard={() => {}}
        onDeleteStep={() => {}}
        canDeleteStep={() => false}
        deleteTooltip="cannot delete"
      />,
    );
    const remove = screen.getByLabelText("step.delete_aria");
    expect(remove.getAttribute("title")).toBe("loading_document");
    sync(provider);
    expect(remove.getAttribute("title")).toBe("cannot delete");
  });

  it("name it on a layer's delete button too", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const geometry = stageGeometryOf({ w: 1240, h: 768 }, { w: 1440, h: 900 })!;
    const layer = {
      key: "L1", id: 1, layer_number: 1 as const, title: "T", button_label: null, content: "", titleYText: null,
      contentYText: null, buttonLabelYText: null, canDelete: false, deleteTooltip: "has a second panel",
    };
    render(
      <StagePanels
        geometry={geometry}
        selectionKey="k"
        layer1={layer}
        layer2={null}
        level={1}
        request={{ opener: null, focus: false } as never}
        onClose={() => {}}
        onDelete={() => {}}
        renderPanel={() => null}
      />,
    );
    const remove = screen.getByLabelText("layer.delete_title");
    expect(remove.getAttribute("title")).toBe("loading_document");
    sync(provider);
    expect(remove.getAttribute("title")).toBe("has a second panel");
  });
});
