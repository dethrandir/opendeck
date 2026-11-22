import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.OPENDECK_SERVER_URL ?? "http://127.0.0.1:3001";
const webPort = Number.parseInt(process.env.WEB_PORT ?? "5173", 10);
const cliPortIndex = process.argv.indexOf("--port");
const cachePort = cliPortIndex < 0 ? webPort : Number(process.argv[cliPortIndex + 1]);
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The kitchen sink is a development-only designer workbench. It gets its own
 * HTML document from this middleware and imports `/src/dev/kitchen-sink.tsx`
 * directly, so it is never an input of the production build.
 *
 * This plugin deliberately does not serve pack files or intercept `/api`.
 * Gallery art comes from explicit `?url` imports in `src/dev/gallery-assets.ts`,
 * so the normal dev client keeps using the authenticated asset API.
 */
function kitchenSinkDevPlugin(): Plugin {
  const kitchenSinkHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#0c1714" />
    <meta name="robots" content="noindex, nofollow" />
    <title>OpenDeck — Development kitchen sink</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/dev/kitchen-sink.tsx"></script>
  </body>
</html>`;

  return {
    name: "opendeck-kitchen-sink-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (
          (req.method === "GET" || req.method === "HEAD") &&
          (url === "/dev/kitchen-sink" || url.startsWith("/dev/kitchen-sink?"))
        ) {
          void server
            .transformIndexHtml(url, kitchenSinkHtml)
            .then((html) => {
              res.statusCode = 200;
              res.setHeader("Content-Type", "text/html; charset=utf-8");
              res.setHeader("Cache-Control", "no-store");
              res.end(html);
            })
            .catch(next);
          return;
        }
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if ((req.url ?? "").startsWith("/dev/")) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("Not found");
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  // The playtest and browser tests run independent Vite servers concurrently.
  // Their optimized React modules must never overwrite each other's cache.
  cacheDir: `node_modules/.vite-${Number.isInteger(cachePort) ? cachePort : 5173}`,
  resolve: { dedupe: ["react", "react-dom"] },
  optimizeDeps: { entries: ["index.html", "src/dev/kitchen-sink.tsx"] },
  plugins: [react(), kitchenSinkDevPlugin()],
  server: {
    port: Number.isFinite(webPort) && webPort > 0 ? webPort : 5173,
    strictPort: true,
    fs: {
      // Explicit gallery asset imports live in the checked-in starter pack
      // outside the app root. This grants Vite module access only to the repo.
      allow: [repoRoot],
    },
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
