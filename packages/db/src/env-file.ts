import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Loads `.env` then `.env.local` from the repository root (first definition wins, real env vars win over both). */
export function loadRootEnv(startDir: string = process.cwd()): void {
  let dir = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) {
      for (const name of [".env.local", ".env"]) {
        const file = join(dir, name);
        if (existsSync(file)) process.loadEnvFile(file);
      }
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
