import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { isReviewReport, parseReviewReport } from "./reviewReport";

const example = JSON.parse(readFileSync(new URL("../../skills/threadex-code-review/example.json", import.meta.url), "utf8"));

test("the installed skill example satisfies the results viewer contract", () => {
  assert.ok(isReviewReport(example));
  assert.ok(isReviewReport({
    ...example, verdict: "ok", findings: [],
    counts: { block: 0, shouldFix: 0, track: 0, notes: 0, dropped: 0 }
  }));
});

test("unrelated, partial and internally inconsistent reports keep the ordinary JSON view", () => {
  const first = example.findings[0];
  for (const candidate of [
    null, {}, { ...example, schemaVersion: "threadex-review.v2" },
    { ...example, findings: [{ ...first, evidence: null }] },
    { ...example, findings: [{ ...first, counterexample: { actor: ["broken"] } }] },
    { ...example, counts: { ...example.counts, block: 5 } },
    { ...example, findings: [first, first], counts: { ...example.counts, shouldFix: 2 } }
  ]) assert.equal(isReviewReport(candidate), false);
});

test("dropped findings can explain their exclusion in reason alone", () => {
  const entry = { title: "Duplicate warning", reason: "Covered by F1." };
  const report = { ...example, counts: { ...example.counts, dropped: 1 }, dropped: [entry] };
  assert.deepEqual(parseReviewReport(report)?.dropped, [entry]);
  assert.ok(parseReviewReport({ ...report, dropped: [{ ...entry, detail: null }] }));
  assert.equal(parseReviewReport({ ...report, dropped: [{ ...entry, detail: {} }] }), null);
});
