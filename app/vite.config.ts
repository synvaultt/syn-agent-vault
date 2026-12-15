import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const HERE = dirname(fileURLToPath(import.meta.url));

// "/app" → "/app/" and "/docs" → "/docs/" so the dev server serves those pages
// instead of falling back to the landing page.
const appSlash: Plugin = {
  name: "syn-app-slash",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const m = req.url?.match(/^\/(app|docs)(\?.*)?$/);
      if (m) {
        res.writeHead(301, { location: `/${m[1]}/${m[2] ?? ""}` });
        return res.end();
      }
      next();
    });
  },
};

// Three pages: the landing page at /, the dashboard at /app/ and the docs at /docs/.
// /api → app/api-server.ts (vault on-chain + agent feed)
// /oracle → Syn oracle (live CoinGecko market data + SSE feed)
export default defineConfig({
  plugins: [appSlash, react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: { landing: resolve(HERE, "index.html"), app: resolve(HERE, "app/index.html"), docs: resolve(HERE, "docs/index.html") },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8790",
      "/oracle": { target: "http://127.0.0.1:8787", rewrite: (p) => p.replace(/^\/oracle/, "") },
    },
  },
});
