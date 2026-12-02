import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

/** The cache directory React Router gives the dev server it starts inside a build. */
const CHILD_COMPILER_CACHE_DIR = "node_modules/.vite-child-compiler";

/**
 * Switches off dependency pre-bundling in the dev server React Router starts
 * during a build to read route modules' exports (its "child compiler"). That
 * server receives the Cloudflare plugin, which turns on dependency discovery
 * for the worker environment, so it starts pre-bundling packages it never
 * loads; React Router closes it when the build ends, and esbuild reports a run
 * still in progress as "The build was canceled" and "Unexpected end of JSON
 * input". The build output is the same either way. The main build does not use
 * the optimizer, and `npm run dev` keeps it, since only the child compiler
 * carries this cache directory.
 */
function childCompilerWithoutDepOptimizer(): Plugin {
  let isChildCompiler = false;
  return {
    name: "telar:child-compiler-without-dep-optimizer",
    enforce: "post",
    config(config) {
      isChildCompiler = config.cacheDir === CHILD_COMPILER_CACHE_DIR;
    },
    configEnvironment(_name, options) {
      if (!isChildCompiler) return;
      options.optimizeDeps = {
        ...options.optimizeDeps,
        noDiscovery: true,
        include: [],
        entries: [],
      };
    },
  };
}

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify(process.env.BUILD_SHA ?? "dev"),
  },
  server: {
    port: 4005,
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tailwindcss(),
    reactRouter(),
    tsconfigPaths(),
    childCompilerWithoutDepOptimizer(),
  ],
});
