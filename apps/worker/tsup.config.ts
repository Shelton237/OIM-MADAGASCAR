import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  // Workspace packages are shipped as TypeScript sources: bundle them. Native modules stay external.
  noExternal: [/^@mdp\//],
  external: ["@node-rs/argon2", "pg", "pg-native"],
});
