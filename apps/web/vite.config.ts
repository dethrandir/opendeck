import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.OPENDECK_SERVER_URL ?? "http://127.0.0.1:3001";
const webPort = Number.parseInt(process.env.WEB_PORT ?? "5173", 10);
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const packsRoot = path.join(repoRoot, "packs");

const MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".json": "application/json",
};

/**
 * The kitchen sink is a development-only designer workbench. It gets its own
 * HTML document from this middleware and imports `/src/dev/kitchen-sink.tsx`
 * directly, so it is never an input of the production build. The same
 * middleware serves protected starter-pack assets from the repo checkout, so
 * fixture cards and emotes render with no game backend running.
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
        if (url === "/dev/kitchen-sink" || url.startsWith("/dev/kitchen-sink?")) {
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

        const assetPrefix = "/api/v1/assets/";
        if (
          (req.method === "GET" || req.method === "HEAD") &&
          url.startsWith(assetPrefix)
        ) {
          const relative = decodeURIComponent(
            url.slice(assetPrefix.length).split("?")[0] ?? "",
          ).replace(/^\/+/, "");
          const filePath = path.resolve(packsRoot, relative);
          if (
            !filePath.startsWith(`${packsRoot}${path.sep}`) ||
            !existsSync(filePath) ||
            !statSync(filePath).isFile()
          ) {
            next();
            return;
          }
          res.statusCode = 200;
          res.setHeader(
            "Content-Type",
            MIME_TYPES[path.extname(filePath).toLowerCase()] ??
              "application/octet-stream",
          );
          res.setHeader("Cache-Control", "no-store");
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          createReadStream(filePath).pipe(res);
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
  plugins: [react(), kitchenSinkDevPlugin()],
  server: {
    port: Number.isFinite(webPort) && webPort > 0 ? webPort : 5173,
    strictPort: true,
    fs: {
      // The dev-only fixture asset middleware reads straight from the checkout;
      // keep that explicit for editors and future Vite strict-fs defaults.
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
