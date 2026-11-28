import { describe, expect, it } from "vitest";
import { DATA_STATES, type DataState } from "@/features/shell/lib/states";
import { actionFor, needsConfirmation, waitReasonFor, type ActionName } from "./transitions";

/**
 * Non-regression of the validation circuit as the screen names it: every (from, to) pair that carries an action,
 * and no other. A change here is a change of the circuit and needs a decision, not a layout change.
 */
const CIRCUIT: Record<string, ActionName> = {
  "ingested>provisional": "release",
  "provisional>under_review": "submit",
  "under_review>regional_review": "forward",
  "under_review>validated": "validate",
  "regional_review>validated": "validate",
  "under_review>rejected": "reject",
  "regional_review>rejected": "reject",
  "rejected>provisional": "restore",
  "validated>published": "publish",
  "validated>under_review": "reopen",
  "published>under_review": "reopen",
  "regional_review>under_review": "reopen",
};

describe("validation circuit shown by the screen", () => {
  it("names exactly the known transitions", () => {
    const found: Record<string, ActionName> = {};
    for (const from of DATA_STATES) {
      for (const to of DATA_STATES) {
        const action = actionFor(from, to);
        if (action) found[`${from}>${to}`] = action;
      }
    }
    expect(found).toEqual(CIRCUIT);
  });

  it("knows the seven states of a batch", () => {
    expect([...DATA_STATES].sort()).toEqual(["ingested", "provisional", "published", "regional_review", "rejected", "under_review", "validated"]);
  });

  it("asks for a confirmation before every action except the submission", () => {
    const actions = [...new Set(Object.values(CIRCUIT))];
    expect(actions.filter((a) => !needsConfirmation(a))).toEqual(["submit"]);
  });

  it("says who is expected to act in each state", () => {
    const expected: Record<DataState, string> = {
      ingested: "waitCountry",
      provisional: "waitCountry",
      rejected: "waitCountry",
      under_review: "waitHq",
      regional_review: "waitRegional",
      validated: "waitPublish",
      published: "locked",
    };
    for (const state of DATA_STATES) expect(waitReasonFor(state), state).toBe(expected[state]);
  });
});
