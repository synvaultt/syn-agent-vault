import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// /api → app/api-server.ts (vault on-chain + agent feed)
// /oracle → Syn oracle (live CoinGecko market data + SSE feed)
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8790",
      "/oracle": { target: "http://127.0.0.1:8787", rewrite: (p) => p.replace(/^\/oracle/, "") },
    },
  },
});
