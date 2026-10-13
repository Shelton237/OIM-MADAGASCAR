import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Child workspaces own their integration setup and database resets.
    // Turbo runs those suites separately; this package must not rediscover them.
    include: ["src/**/*.test.ts", "core/**/*.test.ts", "test/**/*.test.ts"],
  },
});
