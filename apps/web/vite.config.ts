import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { localOriginRedirect } from "./src/dev-origin.ts";

export default defineConfig({
  plugins: [
    {
      name: "local-sign-in-origin",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const destination = localOriginRedirect(process.env.APP_ORIGIN, request);
          if (!destination) return next();
          // One origin keeps the login's origin check and session cookies consistent.
          response.writeHead(302, { Location: destination, "Cache-Control": "no-store" });
          response.end();
        });
      },
    },
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  server: {
    port: 5173,
    strictPort: true,
    // Native file events can be missed when workspace packages are edited through
    // a filesystem sandbox, leaving cached contracts older than the importing UI.
    watch: { usePolling: true, interval: 250 },
    proxy: {
      "/health": process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001",
      "/api": process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001",
    },
  },
});
