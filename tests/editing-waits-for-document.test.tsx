// @vitest-environment jsdom
/**
 * A control that writes to the shared document waits for the document.
 *
 * Until the document has arrived, a change written anywhere else is put back
 * by the next save, so the Featured switch on an object's page, the homepage's
 * story order and fields, the settings, the step list, the stage's controls and
 * the in-place fields stay closed. Once it has arrived they write into it, and
 * a connection that drops afterwards locks nothing.
 *
 * Each case renders the real component with a real Y.Doc and a provider whose
 * sync the test controls. The collaboration context is the only thing mocked.
 *
 * @version v1.5.8-beta
 */

import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventEmitter } from "node:events";
import { createRoutesStub, useLoaderData } from "react-router";
import { EditorView } from "@codemirror/view";
import * as Y from "yjs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}));

const collab = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
  dragEnd: null as null | ((event: unknown) => void),
}));
vi.mock("~/hooks/use-collaboration", () => ({
  useCollaborationContext: () => collab.current,
}));
vi.mock("~/hooks/use-structural-ops", () => ({ useStructuralOps: () => null }));
vi.mock("~/lib/use-iiif-thumbnail", () => ({ useIiifThumbnail: () => null }));
// The homepage's drag is driven by calling the handler its DndContext was given.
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
vi.mock("~/components/features/objects/IiifViewer", () => ({ IiifViewer: () => null }));
vi.mock("~/components/features/objects/CommitAndBuildModal", () => ({ CommitAndBuildModal: () => null }));
vi.mock("~/components/features/editor/VideoEmbed", () => ({ VideoEmbed: () => null }));
vi.mock("~/components/features/editor/AudioPlayer", () => ({ AudioPlayer: () => null }));
vi.mock("~/middleware/auth.server", () => ({ userContext: Symbol("userContext") }));
vi.mock("~/lib/db.server", () => ({ getDb: vi.fn() }));
vi.mock("~/lib/active-project.server", () => ({ resolveActiveProjectFromRequest: vi.fn() }));
vi.mock("~/lib/crypto.server", () => ({ decrypt: vi.fn() }));
vi.mock("~/lib/error-capture", () => ({ recordError: vi.fn() }));
vi.mock("~/lib/github.server", () => ({ githubHeaders: vi.fn() }));
vi.mock("~/lib/commit.server", () => ({ dispatchWorkflow: vi.fn(), getJobSteps: vi.fn(), mapStepsToBuildPhases: vi.fn() }));
vi.mock("~/lib/github-status.server", () => ({ bumpProjectHeadFrom: vi.fn(async () => true) }));
vi.mock("~/lib/github-app.server", () => ({ getInstallationToken: vi.fn() }));
vi.mock("~/lib/object-repo-delete.server", () => ({ deleteObjectWithRecord: vi.fn() }));

import ObjectDetailPage from "~/routes/_app.objects.$objectId";
import ConfigPage from "~/routes/_app.config";
import { HomepageEditor } from "~/components/features/pages/HomepageEditor";
import { StepSidebar } from "~/components/features/editor/StepSidebar";
import { ViewerBottomBar } from "~/components/features/editor/ViewerBottomBar";
import { StageRegionControls } from "~/components/features/editor/StageRegionControls";
import { InlineTextField } from "~/components/ui/InlineTextField";
import { InPlaceText } from "~/components/ui/InPlaceText";
import { MarkdownEditor } from "~/components/ui/MarkdownEditor";

// ---------------------------------------------------------------------------
// The document and its provider
// ---------------------------------------------------------------------------

/** A provider that has not synced; `sync` delivers the document, `drop` loses the socket. */
function makeProvider() {
  const provider = new EventEmitter() as EventEmitter & { synced: boolean; awareness: unknown };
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

function setCollab(doc: Y.Doc | null, provider: ReturnType<typeof makeProvider> | null) {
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

const sync = (provider: ReturnType<typeof makeProvider>) =>
  act(() => {
    provider.synced = true;
    provider.emit("sync", true);
  });

const drop = (provider: ReturnType<typeof makeProvider>) =>
  act(() => {
    provider.synced = false;
    provider.emit("status", { status: "disconnected" });
  });

afterEach(() => {
  cleanup();
  collab.current = {};
  collab.dragEnd = null;
});

// ---------------------------------------------------------------------------
// An object's Featured switch
// ---------------------------------------------------------------------------

const OBJECT_DB_ID = 10;

function objectLoaderData() {
  return {
    object: {
      id: OBJECT_DB_ID, project_id: 42, object_id: "mapa", title: "Mapa", description: null, creator: null,
      period: null, year: null, object_type: null, subjects: null, source: null, credit: null, alt_text: null,
      source_url: "objects/mapa/001.jpg", featured: false, image_available: true, missing_from_repo: false,
      course_project_id: null, created_by: 7,
    },
    manifestUrl: null, infoJsonUrl: null, isExternal: false, usedInStories: [],
    rename: { otherIds: [], version: null, stepsRewritten: 0, stepsKept: 0, unresolvedStepValues: [], shared: null },
    siteBase: "https://example.org/site", userRole: "convenor", currentUserId: 7,
  };
}

function docWithObject(withMap = true) {
  const doc = new Y.Doc();
  if (withMap) {
    const map = new Y.Map<unknown>();
    map.set("_id", OBJECT_DB_ID);
    map.set("object_id", "mapa");
    map.set("featured", false);
    map.set("title", new Y.Text("Mapa"));
    doc.getArray<Y.Map<unknown>>("objects").push([map]);
  }
  return doc;
}

async function renderObjectPage(requests: string[]) {
  const loaderData = JSON.parse(JSON.stringify(objectLoaderData()));
  function Page() {
    const Route = ObjectDetailPage as unknown as React.ComponentType<{ loaderData: unknown }>;
    return <Route loaderData={useLoaderData()} />;
  }
  const Stub = createRoutesStub([
    {
      path: "/objects/:objectId",
      Component: Page,
      loader: () => loaderData,
      action: async ({ request }: { request: Request }) => {
        requests.push(String((await request.formData()).get("intent")));
        return { ok: true };
      },
    },
  ]);
  render(<Stub initialEntries={["/objects/10"]} />);
  return screen.findByRole("switch", { name: "mark_featured" }) as Promise<HTMLButtonElement>;
}

describe("the Featured switch on an object's page", () => {
  it("is disabled and writes nothing until the document has arrived", async () => {
    const doc = docWithObject();
    const provider = makeProvider();
    setCollab(doc, provider);
    const requests: string[] = [];
    const featured = await renderObjectPage(requests);

    expect(featured.disabled).toBe(true);
    fireEvent.click(featured);
    await act(async () => {});
    expect(requests).toEqual([]);
    expect(doc.getArray<Y.Map<unknown>>("objects").get(0).get("featured")).toBe(false);
    expect(screen.getByText("loading_document")).toBeTruthy();
  });

  it("writes into the document once it has arrived, and again after the connection drops", async () => {
    const doc = docWithObject();
    const provider = makeProvider();
    setCollab(doc, provider);
    const requests: string[] = [];
    const featured = await renderObjectPage(requests);
    sync(provider);

    expect(featured.disabled).toBe(false);
    fireEvent.click(featured);
    const map = doc.getArray<Y.Map<unknown>>("objects").get(0);
    expect(map.get("featured")).toBe(true);

    drop(provider);
    expect(featured.disabled).toBe(false);
    fireEvent.click(featured);
    expect(map.get("featured")).toBe(false);
    await act(async () => {});
    expect(requests).toEqual([]);
  });

  it("stays closed when the synced document holds no such object", async () => {
    const doc = docWithObject(false);
    const provider = makeProvider();
    setCollab(doc, provider);
    const requests: string[] = [];
    const featured = await renderObjectPage(requests);
    sync(provider);

    expect(featured.disabled).toBe(true);
    fireEvent.click(featured);
    await act(async () => {});
    expect(requests).toEqual([]);
  });

  it("posts to the route only on a page with no document at all", async () => {
    setCollab(null, null);
    const requests: string[] = [];
    const featured = await renderObjectPage(requests);

    expect(featured.disabled).toBe(false);
    fireEvent.click(featured);
    await act(async () => {});
    expect(requests).toEqual(["autosave-object-featured"]);
  });

  it("holds the object's text fields read-only until the document has arrived", async () => {
    const doc = docWithObject();
    const provider = makeProvider();
    setCollab(doc, provider);
    await renderObjectPage([]);
    const title = screen.getAllByRole("textbox")[0] as HTMLInputElement;

    expect(title.readOnly).toBe(true);
    sync(provider);
    expect(title.readOnly).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// In-place and inline text
// ---------------------------------------------------------------------------

describe("a text field before the document has arrived", () => {
  it("keeps what the author types out of local state and takes it once the Y.Text is bound", () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const { rerender } = render(<InlineTextField initialValue="stored" yText={null} />);
    const input = screen.getByRole("textbox") as HTMLInputElement;

    expect(input.readOnly).toBe(true);
    fireEvent.change(input, { target: { value: "typed" } });
    expect(input.value).toBe("stored");

    const yText = doc.getText("field");
    yText.insert(0, "from the document");
    sync(provider);
    rerender(<InlineTextField initialValue="stored" yText={yText} />);
    expect(input.readOnly).toBe(false);
    expect(input.value).toBe("from the document");
    fireEvent.change(input, { target: { value: "typed" } });
    expect(yText.toString()).toBe("typed");

    drop(provider);
    fireEvent.change(input, { target: { value: "typed offline" } });
    expect(yText.toString()).toBe("typed offline");
  });

  it("does not open an in-place field for editing until the document has arrived", () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    render(<InPlaceText yText={null} initialValue="stored" label="field" />);
    const block = screen.getByRole("button", { name: "field" });

    fireEvent.click(block);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(block.getAttribute("aria-disabled")).toBe("true");

    sync(provider);
    expect(block.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(block);
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("holds a Markdown body with no Y.Text read-only, and unlocks without remounting the editor", async () => {
    const doc = new Y.Doc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const view = () => {
      const root = document.querySelector(".cm-editor") as HTMLElement;
      return EditorView.findFromDOM(root)!;
    };
    // One component for the whole test, so a view that survives is the same
    // view and not a new one in a new tree.
    let set!: (next: { yText: Y.Text | null; readOnly: boolean }) => void;
    function Host() {
      const [state, setState] = React.useState<{ yText: Y.Text | null; readOnly: boolean }>({ yText: null, readOnly: false });
      set = setState;
      return <MarkdownEditor initialValue="stored" fieldName="body" projectId={1} yText={state.yText} readOnly={state.readOnly} />;
    }
    const Stub = createRoutesStub([{ path: "/", Component: Host }]);
    render(<Stub initialEntries={["/"]} />);
    await act(async () => {});
    const before = view();
    expect(before.state.readOnly).toBe(true);

    // The document has arrived but holds no text for this field: the same view, still closed.
    sync(provider);
    act(() => set({ yText: null, readOnly: true }));
    await act(async () => {});
    expect(view()).toBe(before);
    expect(before.state.readOnly).toBe(true);

    // A text binds: the editor is open and shows the document's text.
    const yText = doc.getText("body");
    yText.insert(0, "from the document");
    act(() => set({ yText, readOnly: false }));
    await act(async () => {});
    expect(view().state.readOnly).toBe(false);
    expect(view().state.doc.toString()).toBe("from the document");
  });
});

// ---------------------------------------------------------------------------
// The homepage
// ---------------------------------------------------------------------------

function homepageDoc() {
  const doc = new Y.Doc();
  const config = doc.getMap<unknown>("config");
  const landing = new Y.Map<unknown>();
  for (const key of ["welcome_body", "stories_heading", "stories_intro", "objects_heading", "objects_intro"]) {
    landing.set(key, new Y.Text(""));
  }
  config.set("landing", landing);
  config.set("title", new Y.Text("T"));
  config.set("description", new Y.Text("D"));
  const stories = doc.getArray<Y.Map<unknown>>("stories");
  for (const [id, order] of [[1, "a1"], [2, "a2"]] as const) {
    const story = new Y.Map<unknown>();
    story.set("_id", id);
    story.set("story_id", `s${id}`);
    story.set("order_key", order);
    stories.push([story]);
  }
  return doc;
}

const homepageData = {
  project: { id: 42, github_pages_url: null, last_synced_at: null },
  config: { lang: "en", title: "T", description: "D", featured_count: 4 },
  landing: { welcome_body: null, stories_heading: null, stories_intro: null, objects_heading: null, objects_intro: null },
  stories: [1, 2].map((id) => ({
    id, story_id: `s${id}`, title: `Story ${id}`, subtitle: null, byline: null, private: false, draft: false, updated_at: null,
  })),
  storyStepCounts: {},
  storyCoverMap: {},
  objects: [],
  siteBaseUrl: null,
};

async function renderHomepage(actions: string[]) {
  const Stub = createRoutesStub([
    {
      path: "/pages",
      Component: () => <HomepageEditor data={homepageData as never} />,
      action: async ({ request }: { request: Request }) => {
        actions.push(String((await request.formData()).get("intent")));
        return { ok: false };
      },
    },
    { path: "/homepage", action: async () => ({ ok: true }) },
  ]);
  render(<Stub initialEntries={["/pages"]} />);
  await screen.findByText("preview.stories_heading");
}

const orderOf = (doc: Y.Doc) =>
  doc.getArray<Y.Map<unknown>>("stories").toArray().sort((a, b) => String(a.get("order_key")).localeCompare(String(b.get("order_key"))))
    .map((m) => m.get("story_id"));

describe("the homepage editor", () => {
  const drag = () => act(async () => { collab.dragEnd!({ active: { id: 1 }, over: { id: 2 } }); });

  it("holds the story order and the fields until the document has arrived", async () => {
    const doc = homepageDoc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const actions: string[] = [];
    await renderHomepage(actions);

    await drag();
    expect(orderOf(doc)).toEqual(["s1", "s2"]);
    expect(actions).toEqual([]);
    expect(screen.getByText("loading_document")).toBeTruthy();
    const fields = Array.from(document.querySelectorAll("input, textarea")) as Array<HTMLInputElement>;
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.every((field) => field.readOnly)).toBe(true);
  });

  it("moves a story in the document once it has arrived, and posts nothing, also after a drop", async () => {
    const doc = homepageDoc();
    const provider = makeProvider();
    setCollab(doc, provider);
    const actions: string[] = [];
    await renderHomepage(actions);
    sync(provider);
    drop(provider);

    await drag();
    expect(orderOf(doc)).toEqual(["s2", "s1"]);
    expect(actions).toEqual([]);
    expect(screen.queryByText("loading_document")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

describe("the settings page", () => {
  const configData = {
    hasProject: true,
    userRole: "convenor",
    config: { title: "Site", description: "", author: "", email: "", lang: "en", theme: "", url: "", baseurl: "", logo: "", story_key: "" },
    themes: [],
    course: null,
  };

  async function renderConfig() {
    function Page() {
      const Route = ConfigPage as unknown as React.ComponentType<{ loaderData: unknown; actionData: unknown }>;
      return <Route loaderData={useLoaderData()} actionData={undefined} />;
    }
    const Stub = createRoutesStub([{ path: "/config", Component: Page, loader: () => configData }]);
    render(<Stub initialEntries={["/config"]} />);
    return (await screen.findByText("save")).closest("button") as HTMLButtonElement;
  }

  it("holds every field and Save until the document has arrived, and opens them after", async () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const save = await renderConfig();
    const fieldset = save.closest("fieldset") as HTMLFieldSetElement;

    expect(fieldset.disabled).toBe(true);
    expect(screen.getByText("loading_document")).toBeTruthy();
    sync(provider);
    expect(fieldset.disabled).toBe(false);
    drop(provider);
    expect(fieldset.disabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The story editor's controls
// ---------------------------------------------------------------------------

describe("the story editor's controls", () => {
  const noop = () => {};

  it("holds the step list's add, section, delete and reorder until the document has arrived", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const onAddStep = vi.fn();
    const onDeleteStep = vi.fn();
    const onReorderSteps = vi.fn();
    render(
      <StepSidebar
        steps={[
          { id: 1, step_number: 1, question: "Q1", object_id: null, _tempId: null } as never,
          { id: 2, step_number: 2, question: "Q2", object_id: null, _tempId: null } as never,
        ]}
        storyTitle="Story"
        activeStepIndex={1}
        onStepSelect={noop}
        onReorderSteps={onReorderSteps}
        onAddStep={onAddStep}
        onAddSectionCard={noop}
        onDeleteStep={onDeleteStep}
      />,
    );
    const add = screen.getByText("step.add_step") as HTMLButtonElement;
    const section = screen.getByText("step.add_section_break") as HTMLButtonElement;
    const remove = screen.getAllByLabelText("step.delete_aria")[0] as HTMLButtonElement;

    expect([add.disabled, section.disabled, remove.disabled]).toEqual([true, true, true]);
    fireEvent.click(add);
    fireEvent.click(remove);
    expect(onAddStep).not.toHaveBeenCalled();
    expect(onDeleteStep).not.toHaveBeenCalled();
    collab.dragEnd!({ active: { id: "1" }, over: { id: "2" } });
    expect(onReorderSteps).not.toHaveBeenCalled();

    sync(provider);
    drop(provider);
    collab.dragEnd!({ active: { id: "1" }, over: { id: "2" } });
    expect(onReorderSteps).toHaveBeenCalledWith(0, 1, expect.anything());
    expect([add.disabled, section.disabled, remove.disabled]).toEqual([false, false, false]);
    fireEvent.click(add);
    expect(onAddStep).toHaveBeenCalledTimes(1);
  });

  it("holds Capture position and the page chooser until the document has arrived", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const onCapture = vi.fn();
    const onOpenChooser = vi.fn();
    render(
      <ViewerBottomBar
        coords={null}
        showPageCluster
        page={0}
        pageCount={3}
        onPrevPage={noop}
        onNextPage={noop}
        onOpenChooser={onOpenChooser}
        changePageButtonRef={React.createRef()}
        captureReady
        captured={false}
        onCapture={onCapture}
        canReset={false}
        onReset={noop}
      />,
    );
    const capture = screen.getByText("viewer.capture_position").closest("button") as HTMLButtonElement;
    const choose = screen.getByText("viewer.change_page").closest("button") as HTMLButtonElement;

    expect([capture.disabled, choose.disabled]).toEqual([true, true]);
    fireEvent.click(capture);
    fireEvent.click(choose);
    expect(onCapture).not.toHaveBeenCalled();
    expect(onOpenChooser).not.toHaveBeenCalled();

    sync(provider);
    expect([capture.disabled, choose.disabled]).toEqual([false, false]);
    fireEvent.click(capture);
    expect(onCapture).toHaveBeenCalledTimes(1);
  });

  it("holds Change object and Loop until the document has arrived", () => {
    const provider = makeProvider();
    setCollab(new Y.Doc(), provider);
    const onChangeObject = vi.fn();
    const onToggleLoop = vi.fn();
    render(
      <StageRegionControls
        region={null}
        isStepZero={false}
        objectLabel="Film"
        stepIndicatorLabel="1"
        changeObjectButtonRef={React.createRef()}
        onChangeObject={onChangeObject}
        zoom={null}
        iiifBar={null}
        stepZeroCoords={undefined}
        mediaBar={{
          mediaType: "youtube", stepKey: 1, videoDuration: 0, videoCurrentTime: 0, clipStartSeconds: null,
          clipEndSeconds: null, loopEnabled: false, onClipChange: noop, onPreviewClip: noop, onToggleLoop,
        }}
        undoShown={false}
        onUndo={noop}
      />,
    );
    const change = screen.getByLabelText("viewer.change_object") as HTMLButtonElement;
    const loop = screen.getByRole("switch") as HTMLButtonElement;

    expect([change.disabled, loop.disabled]).toEqual([true, true]);
    fireEvent.click(change);
    expect(onChangeObject).not.toHaveBeenCalled();

    sync(provider);
    expect([change.disabled, loop.disabled]).toEqual([false, false]);
    fireEvent.click(loop);
    expect(onToggleLoop).toHaveBeenCalledWith(true);
  });
});
