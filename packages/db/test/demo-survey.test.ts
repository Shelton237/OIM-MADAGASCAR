import { expect, it } from "vitest";
import { buildDemoData } from "../scripts/demo/dataset";
import { HEALTH_QUESTIONS } from "../scripts/demo/questions";
it("the generated interviews print the survey percentages of the mock-up nationally", () => {
  const fms = buildDemoData().records.filter((r) => r.form === "fms");
  const bad: string[] = [];
  for (const q of HEALTH_QUESTIONS) {
    const cnt = new Map<string, number>();
    for (const r of fms) { const v = r.payload[q.key] as string | undefined; if (v) for (const k of v.split(" ")) cnt.set(k, (cnt.get(k) ?? 0) + 1); }
    if (q.type === "yesno") { const s = Math.round(((cnt.get("yes") ?? 0) / 2709) * 100); if (s !== q.yesShare) bad.push(`${q.key} ${s}`); }
    else for (const c of q.choices!) { const s = Math.round(((cnt.get(c.key) ?? 0) / 2709) * 100); if (s !== c.weight) bad.push(`${q.key}.${c.key} ${s}!=${c.weight}`); }
  }
  expect(bad).toEqual([]);
});
