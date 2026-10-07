import type { ThresholdRule } from "@mdp/shared";

/** Pure threshold logic (R-AL-2). No I/O. */

export interface RuleOutcome {
  breached: boolean;
  /** Value of the current window. */
  value: number | null;
  /** Value of the preceding window (relative rules), null for absolute rules. */
  baseline: number | null;
  /** Rise in percent over the preceding window; null when undefined (zero baseline). */
  changePct: number | null;
}

export interface RuleOverride {
  value?: number;
  percent?: number;
}

export function evaluateRule(rule: ThresholdRule, current: number | null, previous: number | null, override?: RuleOverride): RuleOutcome {
  if (rule.type === "absolute") {
    const limit = override?.value ?? rule.value;
    const breached = current !== null && (rule.operator === "gte" ? current >= limit : current > limit);
    return { breached, value: current, baseline: null, changePct: null };
  }
  const percent = override?.percent ?? rule.percent;
  if (current === null || current < rule.minCurrent) return { breached: false, value: current, baseline: previous, changePct: null };
  if (previous === null || previous === 0) {
    const breached = rule.zeroBaselineValue !== null && current >= rule.zeroBaselineValue;
    return { breached, value: current, baseline: previous, changePct: null };
  }
  const changePct = ((current - previous) / Math.abs(previous)) * 100;
  return { breached: changePct > percent, value: current, baseline: previous, changePct };
}

/** Number of days summed by the rule for the current window. */
export function windowDays(rule: ThresholdRule): number {
  return rule.type === "absolute" ? rule.windowDays : rule.days;
}
