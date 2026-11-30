import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

// Build output goes to public/app, which the Worker serves at "/" and /app/*.
// (The old v1 console under public/ui was removed on 2026-12-01; only join-assets remains.)
export default defineConfig({
  base: "/app/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    outDir: "../public/app",
    emptyOutDir: true,
    sourcemap: false,
  },
});
