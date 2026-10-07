import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const webRoot = fileURLToPath(new URL("../../web", import.meta.url));
const selfSrc = fileURLToPath(new URL("./src/index.ts", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/(.*)$/, replacement: `${webRoot}/$1` },
      { find: "@mdp/integrations", replacement: selfSrc },
    ],
  },
  test: {
    // Integration tests share one PostgreSQL database (DATABASE_URL_TEST): run files sequentially.
    fileParallelism: false,
    globalSetup: ["./test/global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
