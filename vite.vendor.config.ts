import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const MERMAID_STUB_ID = "\0stub:mermaid-to-excalidraw";
const LOCALE_STUB_ID = "\0stub:unused-locale";
const REACT_BRIDGE_PREFIX = "\0react-bridge:";

const BRIDGED_REACT_MODULES: Record<string, string> = {
  react: `
    const m = window.__ED_REACT_BRIDGE__["react"];
    export default m;
    export const {
      Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense,
      act, cache, cloneElement, createContext, createElement, createRef, forwardRef,
      isValidElement, lazy, memo, startTransition, unstable_useCacheRefresh,
      use, useActionState, useCallback, useContext, useDebugValue, useDeferredValue,
      useEffect, useId, useImperativeHandle, useInsertionEffect, useLayoutEffect,
      useMemo, useOptimistic, useReducer, useRef, useState, useSyncExternalStore,
      useTransition, version, __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
    } = m;
  `,
  "react-dom": `
    const m = window.__ED_REACT_BRIDGE__["react-dom"];
    export default m;
    export const {
      createPortal, flushSync, preconnect, prefetchDNS, preinit, preinitModule,
      preload, preloadModule, requestFormReset, unstable_batchedUpdates,
      useFormState, useFormStatus, version, __DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
    } = m;
  `,
  "react-dom/client": `
    const m = window.__ED_REACT_BRIDGE__["react-dom/client"];
    export default m;
    export const { createRoot, hydrateRoot } = m;
  `,
  "react/jsx-runtime": `
    const m = window.__ED_REACT_BRIDGE__["react/jsx-runtime"];
    export default m;
    export const { Fragment, jsx, jsxs } = m;
  `,
};

function excalidrawVendorPlugin(): Plugin {
  return {
    name: "excalidraw-vendor-bridge",
    enforce: "pre",
    resolveId(source, importer) {
      if (source in BRIDGED_REACT_MODULES) {
        return `${REACT_BRIDGE_PREFIX}${source}`;
      }
      if (source === "@excalidraw/mermaid-to-excalidraw") {
        return MERMAID_STUB_ID;
      }
      if (
        importer &&
        importer.includes("@excalidraw/excalidraw") &&
        /\/locales\/[^/]+\.js$/.test(source)
      ) {
        const base = path.basename(source);
        if (!/^zh-CN/i.test(base) && !/^en(-|\.)/i.test(base)) {
          return LOCALE_STUB_ID;
        }
      }
      return null;
    },
    load(id) {
      if (id.startsWith(REACT_BRIDGE_PREFIX)) {
        const key = id.slice(REACT_BRIDGE_PREFIX.length);
        return BRIDGED_REACT_MODULES[key];
      }
      if (id === MERMAID_STUB_ID) {
        return `export async function parseMermaidToExcalidraw() { throw new Error("Mermaid import is disabled in lightweight local bundle"); }`;
      }
      if (id === LOCALE_STUB_ID) {
        return `export default {};`;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [excalidrawVendorPlugin()],
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    minify: true,
    outDir: "dist/vendor",
    emptyOutDir: true,
    lib: {
      entry: path.resolve(__dirname, "src/vendor/excalidraw-entry.ts"),
      name: "ExcalidrawVendorBundle",
      formats: ["iife"],
      fileName: () => "excalidraw.iife.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
