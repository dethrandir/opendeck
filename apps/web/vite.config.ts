import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.OPENDECK_SERVER_URL ?? "http://127.0.0.1:3001";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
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
    sourcemap: true,
  },
});
