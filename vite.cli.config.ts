import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** Builds the CLI + server into dist/cli.js for Node. Dependencies stay external. */
export default defineConfig({
  build: {
    ssr: fileURLToPath(new URL("./src/cli.ts", import.meta.url)),
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    emptyOutDir: false,
    target: "node22",
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { entryFileNames: "cli.js", format: "es", banner: "#!/usr/bin/env node" },
    },
  },
});
