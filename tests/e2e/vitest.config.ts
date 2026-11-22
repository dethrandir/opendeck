import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@opendeck/shared": path.resolve(repoRoot, "packages/shared/src/index.ts"),
      "@opendeck/engine": path.resolve(repoRoot, "packages/engine/src/index.ts"),
      "@opendeck/sdk": path.resolve(repoRoot, "packages/sdk/src/index.ts"),
    },
  },
  test: {
    root: __dirname,
    include: [
      "tier1/**/*.test.ts",
      "tier2/**/*.test.ts",
      "tier3/**/*.test.ts",
      "tier4/**/*.test.ts",
    ],
    environment: "node",
    globals: false,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    passWithNoTests: false,
  },
});
