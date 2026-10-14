import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";

// Tests of deploy/scripts/backup.sh and restore-test.sh with mocked docker, curl, age and rclone (Linux runners).
const shell = "bash";

const dockerMock = `#!/usr/bin/env bash
set -eu
printf 'docker %s\\n' "$*" >> "$MOCK_LOG"
case "$*" in
  "ps -q"*) [[ "$MOCK_FAILURE" == nodb ]] || echo db-container; exit 0 ;;
  *"pg_restore --list"*) cat > /dev/null; [[ "$MOCK_FAILURE" != corrupt ]]; exit $? ;;
  *pg_dump*) [[ "$MOCK_FAILURE" != dump ]] || exit 1; echo database-dump; exit 0 ;;
  *createdb*) exit 0 ;;
  *"pg_restore -U"*) cat > /dev/null; [[ "$MOCK_FAILURE" != restore ]]; exit $? ;;
  *psql*) cat > /dev/null; printf 'schema_version|0079\\nsubmissions|42\\nusers|3\\n'; exit 0 ;;
  *dropdb*) exit 0 ;;
esac
echo "Unexpected docker call: $*" >&2
exit 2
`;
const logMock = (name) => `#!/usr/bin/env bash
printf '${name} %s\\n' "$*" >> "$MOCK_LOG"
`;
const ageMock = `#!/usr/bin/env bash
printf 'age %s\\n' "$*" >> "$MOCK_LOG"
out=""; in=""
while (( $# )); do case "$1" in -o) out=$2; shift 2 ;; -r|-R|-i) shift 2 ;; -d) shift ;; *) in=$1; shift ;; esac; done
cp "$in" "$out"
`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "mdp-backup-test-"));
  const bin = join(root, "bin");
  mkdirSync(join(root, "backups"), { recursive: true });
  mkdirSync(join(root, "deploy"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), dockerMock, { mode: 0o755 });
  writeFileSync(join(bin, "curl"), logMock("curl"), { mode: 0o755 });
  writeFileSync(join(bin, "rclone"), logMock("rclone"), { mode: 0o755 });
  writeFileSync(join(bin, "age"), ageMock, { mode: 0o755 });
  return { root, bin, log: join(root, "calls.log") };
}

function cleanup(root) {
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
  assert.ok(root.includes("mdp-backup-test-"));
  rmSync(root, { recursive: true, force: true });
}

function run(script, ctx, args, env = {}) {
  const res = spawnSync(shell, [resolve(`deploy/scripts/${script}`), ...args], {
    encoding: "utf8",
    env: { PATH: `${ctx.bin}:${process.env.PATH}`, MOCK_LOG: ctx.log, MOCK_FAILURE: "none", ...env },
  });
  const calls = existsSync(ctx.log) ? readFileSync(ctx.log, "utf8") : "";
  return { ...res, calls };
}

function dumpFile(ctx, name, ageDays) {
  const path = join(ctx.root, "backups", name);
  writeFileSync(path, "old-dump");
  const t = Date.now() / 1000 - ageDays * 86400;
  utimesSync(path, t, t);
}

const list = (ctx, prefix) => readdirSync(join(ctx.root, "backups")).filter((n) => n.startsWith(prefix)).sort();

test("backup: dump, check, retention and heartbeat", () => {
  const ctx = setup();
  try {
    for (let i = 1; i <= 16; i++) dumpFile(ctx, `daily-2026${String(i).padStart(4, "0")}.dump`, 30 - i);
    for (let i = 1; i <= 7; i++) dumpFile(ctx, `pre-${"b".repeat(40)}-${i}.dump`, 20 - i);
    dumpFile(ctx, "mdp-2026-01-01.dump", 100);
    const r = run("backup.sh", ctx, [ctx.root], { BACKUP_HEARTBEAT_URL: "https://hc.example/ping/abc" });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const daily = list(ctx, "daily-");
    assert.equal(daily.length, 14);
    assert.ok(daily.some((n) => /^daily-\d{8}T\d{6}Z\.dump$/.test(n)), "new dump kept");
    assert.ok(!daily.includes("daily-20260001.dump") && !daily.includes("daily-20260002.dump"), "oldest removed");
    assert.equal(list(ctx, "pre-").length, 5);
    assert.ok(list(ctx, "pre-").includes(`pre-${"b".repeat(40)}-7.dump`));
    assert.deepEqual(list(ctx, "mdp-"), ["mdp-2026-01-01.dump"], "files of other tools are left alone");
    assert.equal(list(ctx, "").filter((n) => n.endsWith(".partial")).length, 0);
    assert.match(r.calls, /curl .*https:\/\/hc\.example\/ping\/abc\/start/);
    assert.match(r.calls, /curl .*https:\/\/hc\.example\/ping\/abc\n/);
    assert.doesNotMatch(r.calls, /\/fail/);
    assert.ok(r.calls.indexOf("pg_dump") < r.calls.indexOf("pg_restore --list"));
    assert.doesNotMatch(r.calls, /rclone|age /);
  } finally {
    cleanup(ctx.root);
  }
});

for (const failure of ["dump", "corrupt", "nodb"]) {
  test(`backup: ${failure} failure keeps existing dumps and pings /fail`, () => {
    const ctx = setup();
    try {
      for (let i = 1; i <= 16; i++) dumpFile(ctx, `daily-2026${String(i).padStart(4, "0")}.dump`, 30 - i);
      const r = run("backup.sh", ctx, [ctx.root], { BACKUP_HEARTBEAT_URL: "https://hc.example/ping/abc", MOCK_FAILURE: failure });
      assert.notEqual(r.status, 0);
      assert.equal(list(ctx, "daily-").length, 16, "nothing pruned after a failure");
      assert.equal(list(ctx, "").filter((n) => n.endsWith(".partial")).length, 0);
      assert.match(r.calls, /curl .*\/fail/);
    } finally {
      cleanup(ctx.root);
    }
  });
}

test("backup: encrypted off-site copy, never a plain one", () => {
  const ctx = setup();
  try {
    const r = run("backup.sh", ctx, [ctx.root], { AGE_RECIPIENT: "age1example", RCLONE_REMOTE: "offsite:mdp/", BACKUP_OFFSITE_KEEP_DAYS: "60" });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.calls, /age -r age1example -o .*daily-.*\.dump\.age .*daily-.*\.dump\n/);
    assert.match(r.calls, /rclone copyto --quiet .*\.dump\.age offsite:mdp\/daily-.*\.dump\.age/);
    assert.match(r.calls, /rclone delete --quiet --min-age 60d --include daily-\*\.dump\.age offsite:mdp/);
    assert.equal(list(ctx, "").filter((n) => n.endsWith(".age")).length, 0, "encrypted temporary removed");
  } finally {
    cleanup(ctx.root);
  }
});

test("backup: settings file is read for known keys only", () => {
  const ctx = setup();
  try {
    for (let i = 1; i <= 4; i++) dumpFile(ctx, `daily-2026${String(i).padStart(4, "0")}.dump`, 10 - i);
    writeFileSync(join(ctx.root, "deploy", "backup.env"), `BACKUP_KEEP_DAILY=2\nPATH=/nowhere\nEVIL=$(touch ${join(ctx.root, "pwned")})\n`);
    const r = run("backup.sh", ctx, [ctx.root]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(list(ctx, "daily-").length, 2);
    assert.equal(existsSync(join(ctx.root, "pwned")), false);
  } finally {
    cleanup(ctx.root);
  }
});

for (const [name, args, env] of [
  ["relative root", ["relative/path"], {}],
  ["root with spaces", ["/tmp/a b"], {}],
  ["off-site copy without encryption", null, { RCLONE_REMOTE: "offsite:mdp" }],
  ["plain http heartbeat", null, { BACKUP_HEARTBEAT_URL: "http://hc.example/x" }],
  ["bad retention", null, { BACKUP_KEEP_DAILY: "0" }],
]) {
  test(`backup: refuses ${name}`, () => {
    const ctx = setup();
    try {
      const r = run("backup.sh", ctx, args ?? [ctx.root], env);
      assert.equal(r.status, 2, r.stderr || r.stdout);
      assert.doesNotMatch(r.calls, /pg_dump/);
    } finally {
      cleanup(ctx.root);
    }
  });
}

test("restore test: newest dump, counts, temporary database dropped", () => {
  const ctx = setup();
  try {
    dumpFile(ctx, "daily-20260101T000000Z.dump", 3);
    dumpFile(ctx, `pre-${"c".repeat(40)}-x.dump`, 1);
    const r = run("restore-test.sh", ctx, [ctx.root]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /Restoring pre-c{40}-x\.dump/);
    assert.match(r.stdout, /submissions\s+42\s+42/);
    assert.ok(r.calls.indexOf("createdb") < r.calls.indexOf("pg_restore -U"));
    assert.ok(r.calls.indexOf("pg_restore -U") < r.calls.indexOf("dropdb"));
  } finally {
    cleanup(ctx.root);
  }
});

test("restore test: a failed restore still drops the temporary database", () => {
  const ctx = setup();
  try {
    dumpFile(ctx, "daily-20260101T000000Z.dump", 1);
    const r = run("restore-test.sh", ctx, [ctx.root], { MOCK_FAILURE: "restore" });
    assert.notEqual(r.status, 0);
    assert.match(r.calls, /dropdb/);
    assert.doesNotMatch(r.calls, /psql/);
  } finally {
    cleanup(ctx.root);
  }
});

test("restore test: decrypts an age copy and removes the clear temporary file", () => {
  const ctx = setup();
  try {
    dumpFile(ctx, "daily-20260101T000000Z.dump.age", 1);
    const identity = join(ctx.root, "key.txt");
    writeFileSync(identity, "AGE-SECRET-KEY-TEST");
    const r = run("restore-test.sh", ctx, [ctx.root, join(ctx.root, "backups", "daily-20260101T000000Z.dump.age")], { AGE_IDENTITY: identity });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.calls, /age -d -i /);
    assert.equal(list(ctx, ".restore-").length, 0);
  } finally {
    cleanup(ctx.root);
  }
});

test("restore test: no dump available", () => {
  const ctx = setup();
  try {
    const r = run("restore-test.sh", ctx, [ctx.root]);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.calls, /createdb/);
  } finally {
    cleanup(ctx.root);
  }
});
