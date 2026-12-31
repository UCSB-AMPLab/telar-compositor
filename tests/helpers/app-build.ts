/**
 * The application as React Router's request handler receives it, without a
 * build: the route list from `app/routes.ts`, the real route modules, root and
 * server entry, and an asset manifest that names every route as a build's does.
 * A test can so compare whole answers, HTML included.
 *
 * @version v1.6.0-beta
 */

import {
  UNSAFE_withComponentProps as withComponentProps,
  UNSAFE_withErrorBoundaryProps as withErrorBoundaryProps,
  type ServerBuild,
} from "react-router";
import routeConfig from "../../app/routes";
import * as entry from "../../app/entry.server";
import * as root from "../../app/root";

type Entry = { id?: string; path?: string; index?: boolean; file: string; children?: Entry[] };

const modules = import.meta.glob("../../app/routes/*.tsx") as Record<
  string,
  () => Promise<Record<string, unknown>>
>;

/** A build wraps a route's components, which is how they receive `loaderData` as a prop. */
function wrapped(module: Record<string, unknown>): Record<string, unknown> {
  const { default: Page, ErrorBoundary } = module as { default?: never; ErrorBoundary?: never };
  return {
    ...module,
    ...(Page ? { default: withComponentProps(Page) } : {}),
    ...(ErrorBoundary ? { ErrorBoundary: withErrorBoundaryProps(ErrorBoundary) } : {}),
  };
}

export async function appBuild(): Promise<ServerBuild> {
  const routes: Record<string, Record<string, unknown>> = {
    root: { id: "root", path: "", module: wrapped(root) },
  };
  async function add(entries: Entry[], parentId: string): Promise<void> {
    for (const e of entries) {
      const id = e.id ?? e.file.replace(/\.tsx?$/, "");
      routes[id] = { id, parentId, path: e.path, index: e.index, module: wrapped(await modules[`../../app/${e.file}`]()) };
      await add(e.children ?? [], id);
    }
  }
  await add((await routeConfig) as Entry[], "root");

  const assets = Object.fromEntries(
    Object.values(routes).map(({ module, ...route }) => {
      const m = module as Record<string, unknown>;
      return [route.id, {
        ...route,
        module: `/assets/${String(route.id).replace(/\W/g, "-")}.js`,
        imports: [],
        css: [],
        hasAction: "action" in m,
        hasLoader: "loader" in m,
        hasClientAction: false,
        hasClientLoader: false,
        hasClientMiddleware: false,
        hasErrorBoundary: "ErrorBoundary" in m,
      }];
    }),
  );
  return {
    entry: { module: entry },
    routes,
    assets: { entry: { module: "/assets/entry.js", imports: [] }, routes: assets, url: "/assets/manifest.js", version: "v" },
    publicPath: "/",
    assetsBuildDirectory: "build/client",
    future: { v8_middleware: true },
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: "lazy", manifestPath: "/__manifest" },
  } as unknown as ServerBuild;
}
