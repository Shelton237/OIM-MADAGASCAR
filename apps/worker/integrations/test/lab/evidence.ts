import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Evidence of a laboratory run: one record per scenario, with the platform job status, the DHIS2 counts and the payload
 * digest. Never a credential, never a payload body. Written to DHIS2_LAB_EVIDENCE_FILE (CI artefact) or the temp dir.
 * Pass or fail of each test is given by the test runner's report, not by this file.
 */
export type ProofLevel = "mock" | "lab" | "national";

export interface EvidenceRecord {
  scenario: string;
  level: ProofLevel;
  jobStatus?: string;
  details?: Record<string, unknown>;
}

export class Evidence {
  readonly records: EvidenceRecord[] = [];
  dhis2Version: string | null = null;

  constructor(readonly level: ProofLevel) {}

  add(scenario: string, jobStatus: string | undefined, details: Record<string, unknown> = {}): void {
    this.records.push({ scenario, level: this.level, jobStatus, details });
  }

  write(file = process.env.DHIS2_LAB_EVIDENCE_FILE ?? join(tmpdir(), "dhis2-lab-evidence.json")): string {
    mkdirSync(dirname(file), { recursive: true });
    const doc = {
      level: this.level,
      dhis2Version: this.dhis2Version,
      image: process.env.DHIS2_LAB_IMAGE ?? null,
      commit: process.env.GITHUB_SHA ?? null,
      runId: process.env.GITHUB_RUN_ID ?? null,
      runAt: new Date().toISOString(),
      synthetic: true,
      records: this.records,
    };
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    return file;
  }
}
