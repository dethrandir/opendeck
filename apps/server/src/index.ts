import { pathToFileURL } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

export { buildApp, type BuildAppOptions } from "./app.js";
export { loadConfig, type ServerConfig } from "./config.js";
export { SERVER_VERSION } from "./version.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp({ config, logger: true });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ port: config.port, host: config.host });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error("Failed to start @opendeck/server:", err);
    process.exit(1);
  });
}
