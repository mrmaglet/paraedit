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
    // paraedit's own UI is translated with Paraglide: ./project.inlang + ./messages/*.json.
    paraglideVitePlugin({
      project: here("./project.inlang"),
      outdir: here("./src/web/paraglide"),
      // A language picked in the menu wins, then the browser's language, then English.
      strategy: ["localStorage", "preferredLanguage", "baseLocale"],
    }),
  ],
  build: {
    outDir: here("./dist/web"),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: { "/api/": { target: "http://localhost:4748", changeOrigin: false } },
  },
});
