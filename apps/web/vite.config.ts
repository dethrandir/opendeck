import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.OPENDECK_SERVER_URL ?? "http://127.0.0.1:3001";
const webPort = Number.parseInt(process.env.WEB_PORT ?? "5173", 10);

export default defineConfig({
  plugins: [react()],
  server: {
    port: Number.isFinite(webPort) && webPort > 0 ? webPort : 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: false,
      },
      "/ws": {
        target: backend,
        ws: true,
        changeOrigin: false,
      },
      "/health": {
        target: backend,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
