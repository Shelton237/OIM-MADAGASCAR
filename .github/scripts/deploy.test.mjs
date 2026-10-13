import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

const commit = "a".repeat(40);
const prefix = "ghcr.io/example/oim";
const shell = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const shellPath = (path) => process.platform === "win32"
  ? path.replaceAll("\\", "/").replace(/^([A-Z]):/i, (_, drive) => `/${drive.toLowerCase()}`)
  : path;

const dockerMock = `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$MOCK_LOG"
case "$1" in
  login) IFS= read -r token || [[ -n "$token" ]]; [[ "$token" == test-ephemeral-token ]]; printf '{}' > "$DOCKER_CONFIG/config.json"; [[ "$MOCK_FAILURE" != registry ]]; exit $? ;;
  pull) exit 0 ;;
  image) shift; shift; shift; shift; printf '%s@sha256:%064d\\n' "$1" 1 | sed 's/:sha-[a-f0-9]*@/@/'; exit 0 ;;
  compose)
    case "$*" in
      *version*|*config*) exit 0 ;;
      *"ps --status running"*) echo db-container; exit 0 ;;
      *"exec -T db"*) [[ "$MOCK_FAILURE" != backup ]] || exit 1; echo database-dump; exit 0 ;;
      *"--exit-code-from migrate"*) [[ "$MOCK_FAILURE" != migration ]]; exit $? ;;
      *"--wait --wait-timeout"*) [[ "$MOCK_FAILURE" != health ]]; exit $? ;;
    esac ;;
esac
echo "Unexpected docker call: $*" >&2
exit 2
`;

for (const failure of ["none", "backup", "migration", "health", "repeat"]) {
  test(`deployment: ${failure}`, () => {
    const root = mkdtempSync(join(tmpdir(), "mdp-deploy-test-"));
    try {
      const release = join(root, "releases", commit);
      const bin = join(root, "bin");
      mkdirSync(join(root, "deploy"), { recursive: true });
      mkdirSync(join(release, "deploy"), { recursive: true });
      mkdirSync(bin);
      writeFileSync(join(root, "deploy", ".env"), "SECRET_KEY=test\n");
      writeFileSync(join(release, "deploy", "docker-compose.prod.yml"), "# mock\n");
      writeFileSync(join(root, "current-release"), failure === "repeat" ? `${commit}\n` : "previous\n");
      if (failure === "repeat") writeFileSync(join(root, "previous-release"), "previous\n");
      writeFileSync(join(bin, "docker"), dockerMock, { mode: 0o755 });
      // Git Bash has no flock. The production lock uses the actual Linux utility.
      if (process.platform === "win32") {
        writeFileSync(join(bin, "flock"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
      }
      const log = join(root, "calls.log");
      const result = spawnSync(shell, [shellPath(resolve("deploy/scripts/deploy.sh")), shellPath(root), commit, prefix], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${shellPath(bin)}:${process.env.PATH}`, MOCK_LOG: shellPath(log), MOCK_FAILURE: failure },
      });
      const success = failure === "none" || failure === "repeat";
      assert.equal(result.status === 0, success, result.stderr || result.stdout);
      const calls = readFileSync(log, "utf8");
      if (success) {
        assert.equal(readFileSync(join(root, "current-release"), "utf8"), `${commit}\n`);
        assert.equal(readFileSync(join(root, "previous-release"), "utf8"), "previous\n");
        assert.match(readFileSync(join(release, "images.env"), "utf8"), /WEB_IMAGE=ghcr\.io\/example\/oim-web@sha256:/);
        assert.ok(calls.indexOf("exec -T db") < calls.indexOf("--exit-code-from migrate"));
        assert.ok(calls.indexOf("--exit-code-from migrate") < calls.indexOf("--wait --wait-timeout"));
      } else {
        assert.equal(readFileSync(join(root, "current-release"), "utf8"), "previous\n");
        assert.equal(existsSync(join(release, "images.env")), false);
        if (failure === "backup") assert.doesNotMatch(calls, /--exit-code-from migrate/);
        if (failure !== "health") assert.doesNotMatch(calls, /--wait --wait-timeout/);
      }
    } finally {
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
      assert.ok(root.includes("mdp-deploy-test-"));
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const failure of ["none", "registry", "health"]) {
  test(`temporary registry credentials: ${failure}`, () => {
    const root = mkdtempSync(join(tmpdir(), "mdp-deploy-test-"));
    try {
      const release = join(root, "releases", commit);
      const bin = join(root, "bin");
      mkdirSync(join(root, "deploy"), { recursive: true });
      mkdirSync(join(release, "deploy", "scripts"), { recursive: true });
      mkdirSync(bin);
      writeFileSync(join(root, "deploy", ".env"), "SECRET_KEY=test\n");
      writeFileSync(join(release, "deploy", "docker-compose.prod.yml"), "# mock\n");
      copyFileSync("deploy/scripts/deploy.sh", join(release, "deploy", "scripts", "deploy.sh"));
      writeFileSync(join(bin, "docker"), dockerMock, { mode: 0o755 });
      if (process.platform === "win32") writeFileSync(join(bin, "flock"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
      const log = join(root, "calls.log");
      const result = spawnSync(shell, [shellPath(resolve("deploy/scripts/registry-deploy.sh")), shellPath(root), commit, prefix, "test-user"], {
        encoding: "utf8",
        input: "test-ephemeral-token\n",
        env: { ...process.env, PATH: `${shellPath(bin)}:${process.env.PATH}`, MOCK_LOG: shellPath(log), MOCK_FAILURE: failure },
      });
      assert.equal(result.status === 0, failure === "none", result.stderr || result.stdout);
      assert.deepEqual(readdirSync(release).filter((name) => name.startsWith(".registry.")), []);
      assert.doesNotMatch(readFileSync(log, "utf8"), /test-ephemeral-token/);
      assert.doesNotMatch(result.stdout + result.stderr, /test-ephemeral-token/);
    } finally {
      assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
      assert.ok(root.includes("mdp-deploy-test-"));
      rmSync(root, { recursive: true, force: true });
    }
  });
}
