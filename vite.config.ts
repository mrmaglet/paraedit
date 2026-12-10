import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { paraglideVitePlugin } from "@inlang/paraglide-js";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("./src/web"),
  plugins: [
    react(),
    tailwindcss(),
    // paraglide-editor's own UI is translated with Paraglide: ./project.inlang + ./messages/*.json.
    paraglideVitePlugin({
      project: here("./project.inlang"),
      outdir: here("./src/web/paraglide"),
      // A language picked in the menu wins, then the browser's language, then English.
      strategy: ["localStorage", "preferredLanguage", "baseLocale"],
      // The same files for dev and build. By default `vite build` writes a
      // facade over virtual modules into outdir, which breaks a dev server
      // running at the same time ("Failed to resolve virtual:paraglide/…").
      outputStructure: "locale-modules",
    }),
  ],
  build: {
    outDir: here("./dist/web"),
    emptyOutDir: true,
    // Flags stay separate files, fetched only for the languages shown,
    // instead of ~280 data URLs inlined into the bundle.
    assetsInlineLimit: (file) => (file.includes("flag-icons") ? false : undefined),
  },
  server: {
    // Not Vite's default 5173, so paraglide-editor runs next to other projects' dev servers.
    port: 5747,
    strictPort: true,
    proxy: { "/api/": { target: "http://localhost:4748", changeOrigin: false } },
  },
});
