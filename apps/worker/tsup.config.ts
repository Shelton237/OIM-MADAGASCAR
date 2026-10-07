import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  clean: true,
  // Workspace packages are shipped as TypeScript sources: bundle them. Native modules stay external.
  noExternal: [/^@mdp\//],
  // Bundled CommonJS packages (e.g. exceljs) call require() on Node built-ins; provide it in the ESM output.
  banner: { js: "import { createRequire as __mdpCreateRequire } from \"node:module\"; const require = __mdpCreateRequire(import.meta.url);" },
  external: ["@node-rs/argon2", "pg", "pg-native"],
});
