import { defineConfig } from "vite";

export default defineConfig({
  root: "src",
  // Keep Tauri's own output visible in the terminal.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Without this, Vite watches the Rust tree and reloads the page every
    // time Cargo touches a build artifact.
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // WebView2 is evergreen Chromium, so there's nothing old to down-level for.
    target: "esnext",
  },
});
