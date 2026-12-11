import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseRoundtableConclusion, roundtableIssueKind, roundtableSynthesisMarkdown, withRoundtableConclusion, type RoundtableRound, type RoundtableSummary } from "../roundtable";
import { isReviewReport } from "../reviewReport";

const names = ["Robin", "Willow"];
const findings = {
  taskType: "code_review", template: "summary", overview: "One bug and a test gap were reported.",
  sections: [{ title: "Findings", items: [
    { text: "**P1:** Retry can duplicate writes. See [write.ts:42](/src/write.ts:42).", actors: names },
    { text: "No test covers a reconnect after a partial write.", actors: ["Robin"] }
  ] }, { title: "Open questions", items: [{ text: "The server's retry guarantee was not verified.", actors: ["Willow"] }] }]
};
const issues = [{ topic: "Retry policy", positions: [{ view: "Use idempotency keys", actors: names }] }];

test("task classification selects a validated template and keeps legacy decisions readable", () => {
  const legacy = parseRoundtableConclusion(JSON.stringify({ issues }), names)!;
  assert.deepEqual(legacy, { issues });
  assert.match(roundtableSynthesisMarkdown(legacy, 2), /Consensus/);
  assert.deepEqual(parseRoundtableConclusion(JSON.stringify({ taskType: "decision", template: "decision", issues }), names),
    { taskType: "decision", template: "decision", issues });
  for (const taskType of ["code_review", "research", "summary"]) {
    const parsed = parseRoundtableConclusion("```json\n" + JSON.stringify({ ...findings, taskType }) + "\n```", names)!;
    assert.deepEqual(parsed, { ...findings, taskType });
    const markdown = roundtableSynthesisMarkdown(parsed, 2);
    assert.match(markdown, /One bug and a test gap/);
    assert.match(markdown, /\[write.ts:42\]\(\/src\/write.ts:42\)/);
    assert.match(markdown, /not verified/);
    assert.match(markdown, /Robin, Willow/);
    assert.doesNotMatch(markdown, /Consensus|Disagreements|No position recorded/);
  }
});

test("mismatched classification, mixed schemas and unsupported attribution keep the raw output", () => {
  for (const invalid of [
    { ...findings, taskType: "decision" }, { ...findings, taskType: "unknown" },
    { ...findings, taskType: undefined }, { ...findings, template: undefined },
    { ...findings, template: "unknown" }, { ...findings, issues },
    { taskType: "research", template: "decision", issues }, { template: "decision", issues },
    { ...findings, overview: " " }, { ...findings, sections: {} },
    { ...findings, sections: [null] }, { ...findings, sections: [{ title: "Findings", items: [] }] },
    ...[[], ["Ghost"], ["Robin", 1]].map(actors => ({ ...findings, sections: [{ title: "Findings", items: [{ text: "Bug", actors }] }] })),
    null, [], "Unstructured response"
  ]) assert.equal(parseRoundtableConclusion(JSON.stringify(invalid), names), null, JSON.stringify(invalid));
  assert.equal(parseRoundtableConclusion(JSON.stringify(findings), []), null);
  assert.equal(parseRoundtableConclusion(JSON.stringify(findings), ["Robin", "Robin"]), null);
});

test("a host's mismatched closing bracket is repaired, but truncated or ambiguous output stays raw", () => {
  const decision = { taskType: "decision", template: "decision", issues: [{ topic: "Retry policy", positions: [{ view: "Use keys",
    actors: names, details: [{ actors: ["Robin"], detail: "Keys {stay} [stable]." }, { actors: ["Willow"], detail: "Add a test." }] }] }] };
  const valid = JSON.stringify(decision);
  const swapped = valid.replace('{"actors":["Willow"]', '{"actors":["Willow"}');
  assert.notEqual(swapped, valid);
  assert.deepEqual(parseRoundtableConclusion("```json\n" + swapped + "\n```", names), decision);
  for (const text of [valid.slice(0, -2), valid + "}", swapped.replace('"Add a test."', '"Add a test.')])
    assert.equal(parseRoundtableConclusion(text, names), null, text);
});

test("scope notes stay out of positions, close the decision markdown and never join a summary", () => {
  const scope = [{ actors: ["Willow"], text: "Read-only inspection; deployed state was not verified." }];
  const decision = parseRoundtableConclusion(JSON.stringify({ taskType: "decision", template: "decision", issues, scope }), names)!;
  assert.deepEqual(decision, { taskType: "decision", template: "decision", issues, scope });
  assert.match(roundtableSynthesisMarkdown(decision, 2), /\*\*Consensus\*\*[\s\S]*\*\*Verification scope\*\*\n\n- Willow: Read-only inspection; deployed state was not verified\.$/);
  assert.deepEqual(parseRoundtableConclusion(JSON.stringify({ issues, scope: [] }), names), { issues }, "an empty scope array is omitted");
  assert.deepEqual(parseRoundtableConclusion(JSON.stringify({ issues, scope: [{ actors: ["Robin"], text: " Same note " }, { actors: ["Willow", "Willow"], text: "Same note" }] }), names),
    { issues, scope: [{ actors: ["Robin", "Willow"], text: "Same note" }] }, "identical notes merge their actors");
  for (const invalid of [
    { issues, scope: {} }, { issues, scope: [null] }, { issues, scope: [{ actors: [], text: "No actor" }] },
    { issues, scope: [{ actors: ["Ghost"], text: "Unknown actor" }] }, { issues, scope: [{ actors: ["Robin"], text: " " }] },
    { ...findings, scope }
  ]) assert.equal(parseRoundtableConclusion(JSON.stringify(invalid), names), null, JSON.stringify(invalid));
});

test("item titles and section kinds make a summary scannable, and unusable display hints keep the legacy layout", () => {
  const titled = { taskType: "code_review", template: "summary", overview: "Fix two bugs before merging.", sections: [
    { title: "Findings", items: [{ title: "P2: A failed fallback is logged as Flex", text: "- Evidence: [log.ts:9](/src/log.ts:9)\n- Fix: record the attempted tier.", actors: names }] },
    { title: "Open questions", kind: "questions", items: [{ title: "Which tier served the retry?", text: "The incident logs were not checked.", actors: ["Willow"] }] },
    { title: "Verification scope", kind: "scope", items: [{ text: "No tests were run.", actors: ["Robin"] }] }
  ] };
  const parsed = parseRoundtableConclusion(JSON.stringify(titled), names)!;
  assert.deepEqual(parsed, titled);
  const markdown = roundtableSynthesisMarkdown(parsed, 2);
  assert.match(markdown, /\*\*Findings\*\*\n\n- \*\*P2: A failed fallback is logged as Flex\*\*\n  - Evidence: \[log.ts:9\]\(\/src\/log.ts:9\)\n  - Fix: record the attempted tier\. — Robin, Willow/);
  assert.match(markdown, /\*\*Verification scope\*\*\n\n- No tests were run\. — Robin$/);
  const loose = { ...titled, sections: [{ title: "Findings", kind: "findings", items: [
    { title: " ", text: "Bug", actors: ["Robin"] }, { title: 3, text: "Gap", actors: ["Willow"] }] }] };
  assert.deepEqual(parseRoundtableConclusion(JSON.stringify(loose), names),
    { ...titled, sections: [{ title: "Findings", items: [{ text: "Bug", actors: ["Robin"] }, { text: "Gap", actors: ["Willow"] }] }] });
});

// Shape of a real research round whose host reply put a question in the title and left its text empty.
const researchWithTitleOnlyQuestion = {
  taskType: "research", template: "summary", overview: "Both actors support a schedule first.",
  sections: [
    { title: "Proposals", items: [{ title: "Ship explicit schedules first", text: "Users pre-authorise the run.", actors: names }] },
    { title: "Open questions", kind: "questions", items: [
      { title: "Is waking per actor or per project?", text: "", actors: ["Willow"] },
      { title: "Which tier does AGY offer?", actors: ["Robin"] },
      { title: "Should schedules use a separate table?", text: null, actors: ["Willow"] }
    ] }
  ]
};
const finishedRound = (summary: string, overrides: Partial<RoundtableRound> = {}) => ({
  turnId: "rt_1", sessionId: "tx_1", revision: 3, prompt: "Topic", created: "", status: "done", context: null, summarizerModel: "", hostModel: "", hostEffort: "",
  answers: names.map(name => ({ actor: { id: name, name, model: "", effort: "", systemPrompt: "" }, status: "done", text: "", error: null })),
  summary, synthesis: null, error: null, tokenIn: 0, tokenOut: 0, ...overrides
}) as RoundtableRound;

test("a titled item without text (a question stated in its title) is a complete item", () => {
  const parsed = parseRoundtableConclusion("```json\n" + JSON.stringify(researchWithTitleOnlyQuestion) + "\n```", names)!;
  assert.ok(parsed, "one title-only item must not discard the whole conclusion");
  assert.deepEqual((parsed as RoundtableSummary).sections[1].items, [
    { title: "Is waking per actor or per project?", text: "", actors: ["Willow"] },
    { title: "Which tier does AGY offer?", text: "", actors: ["Robin"] },
    { title: "Should schedules use a separate table?", text: "", actors: ["Willow"] }
  ]);
  assert.equal((parsed as RoundtableSummary).sections[0].items[0].text, "Users pre-authorise the run.");
  const markdown = roundtableSynthesisMarkdown(parsed, 2);
  assert.match(markdown, /- \*\*Is waking per actor or per project\?\*\* — Willow\n- \*\*Which tier does AGY offer\?\*\* — Robin\n- \*\*Should schedules use a separate table\?\*\* — Willow$/);
  assert.match(markdown, /- \*\*Ship explicit schedules first\*\*\n  Users pre-authorise the run\. — Robin, Willow/);
  // Fenced JSON remains parseable even when an item's text itself contains a Markdown code fence.
  const withInnerFence = {
    taskType: "code_review", template: "summary", overview: "One snippet suggested.",
    sections: [{ title: "Findings", items: [{ title: "Wrap helper", text: "Example:\n```ts\nconst ok = true;\n```", actors: ["Robin"] }] }]
  };
  const parsedInner = parseRoundtableConclusion("```json\n" + JSON.stringify(withInnerFence) + "\n```", names)!;
  assert.deepEqual(parsedInner, withInnerFence);
  // Nothing to show is still invalid: an untitled item needs text, and attribution is still required.
  for (const item of [{ text: "", actors: ["Robin"] }, { actors: ["Robin"] }, { title: " ", text: " ", actors: ["Robin"] },
    { title: "Q?", text: 3, actors: ["Robin"] }, { title: "Q?", text: "", actors: [] }, { title: "Q?", text: "", actors: ["Ghost"] }, null])
    assert.equal(parseRoundtableConclusion(JSON.stringify({ ...findings, sections: [{ title: "Findings", items: [item] }] }), names), null, JSON.stringify(item));
});

test("a finished round whose host reply was rejected earlier shows its conclusion without rewriting the stored round", () => {
  const raw = "```json\n" + JSON.stringify(researchWithTitleOnlyQuestion) + "\n```";
  const stored = finishedRound(raw);
  const recovered = withRoundtableConclusion(stored);
  assert.equal(recovered.synthesis?.template, "summary");
  assert.equal(recovered.synthesis?.taskType, "research");
  assert.match(recovered.summary, /^Both actors support a schedule first\./);
  assert.ok(!recovered.summary.includes("```"), "copy text is the readable form, not the fenced JSON");
  assert.equal(stored.synthesis, null, "the stored round is left untouched");
  assert.equal(stored.summary, raw);
  // The same reply is recovered when the host did not fence it.
  assert.equal(withRoundtableConclusion(finishedRound(JSON.stringify(researchWithTitleOnlyQuestion))).synthesis?.taskType, "research");
});

test("rounds that are not recoverable conclusions come back unchanged", () => {
  const unchanged = (round: RoundtableRound) => assert.equal(withRoundtableConclusion(round), round);
  // An ordinary JSON code block that is not a round table conclusion.
  unchanged(finishedRound("```json\n{\"name\":\"threadex\",\"private\":true}\n```"));
  unchanged(finishedRound("Here is the config:\n```json\n{\"taskType\":\"research\"}\n```"));
  // Invalid or truncated JSON, plain prose and an unknown actor keep the raw reply as the fallback.
  unchanged(finishedRound("```json\n{\"taskType\":\"research\",\"template\":\"summary\",\"overview\":\"cut off"));
  unchanged(finishedRound("Both actors agree on a schedule."));
  unchanged(finishedRound(""));
  unchanged(finishedRound("```json\n" + JSON.stringify({ ...researchWithTitleOnlyQuestion, sections: [{ title: "A", items: [{ title: "Q?", actors: ["Ghost"] }] }] }) + "\n```"));
  // Only a finished round without a conclusion is recovered.
  const raw = "```json\n" + JSON.stringify(researchWithTitleOnlyQuestion) + "\n```";
  for (const status of ["queued", "context", "actors", "host", "error", "stopped"] as const) unchanged(finishedRound(raw, { status }));
  const parsed = parseRoundtableConclusion(raw, names)!;
  unchanged(finishedRound(raw, { synthesis: parsed }));
});

test("a review with no findings can state its limits without fabricated sections", () => {
  const empty = { taskType: "code_review", template: "summary", overview: "No findings were reported; runtime behaviour was not tested.", sections: [] };
  const parsed = parseRoundtableConclusion(JSON.stringify(empty), names)!;
  assert.deepEqual(parsed, empty);
  assert.equal(roundtableSynthesisMarkdown(parsed, 2), empty.overview);
});

const reviewExample: unknown = JSON.parse(readFileSync(new URL("../../skills/threadex-code-review/example.json", import.meta.url), "utf8"));
assert.ok(isReviewReport(reviewExample));
const firstFinding = reviewExample.findings[0];
const reviewReport = {
  ...reviewExample,
  findings: [firstFinding, { ...firstFinding, id: "F2", title: "Retry can duplicate writes" }],
  counts: { ...reviewExample.counts, shouldFix: 2 }
};
const review = {
  taskType: "code_review", template: "review", report: reviewReport, issues: [
    { topic: "F2", positions: [
      { view: "Fix now", actors: ["Robin"], details: [{ actors: ["Robin"], detail: "Retries reuse the same key." }] },
      { view: "Verify first", actors: ["Willow"], details: [{ actors: ["Willow"], detail: "The retry path was not exercised." }] }
    ] },
    { topic: "F1", positions: [{ view: "Fix before merge", actors: names, details: [{ actors: ["Willow"], detail: "The draft is overwritten." }] }] }
  ]
};

test("a structured review keeps the report and attributes positions across findings", () => {
  const raw = "```json\n" + JSON.stringify(review) + "\n```";
  const parsed = parseRoundtableConclusion(raw, names)!;
  assert.deepEqual(parsed, review, "the issue order can differ from the report's finding order");
  const markdown = roundtableSynthesisMarkdown(parsed, names.length);
  const reportFence = /^```json\n([\s\S]+?)\n```\n\n/.exec(markdown);
  assert.ok(reportFence);
  assert.deepEqual(JSON.parse(reportFence[1]), reviewReport);
  assert.match(markdown, /\*\*Consensus\*\*[\s\S]*F1 · Switching sessions clears the pending draft[\s\S]*Fix before merge — Robin, Willow[\s\S]*Willow: The draft is overwritten\./);
  assert.match(markdown, /\*\*Disagreements\*\*[\s\S]*F2 · Retry can duplicate writes[\s\S]*Fix now — Robin[\s\S]*Robin: Retries reuse the same key\.[\s\S]*Verify first — Willow[\s\S]*Willow: The retry path was not exercised\./);
  assert.deepEqual(withRoundtableConclusion(finishedRound(raw)).synthesis, review);
});

test("a saved host reply using originalLevel renders the review and its positions", () => {
  const rating = { reviewer: "Robin", dimension: "scenario", originalLevel: 1, reason: "Edge case" };
  const raw = JSON.stringify({ ...review, report: { ...reviewReport, findings: [
    { ...firstFinding, disagreements: [rating] }, reviewReport.findings[1]
  ] } });
  const parsed = withRoundtableConclusion(finishedRound(raw)).synthesis;
  assert.ok(parsed?.template === "review");
  assert.equal(parsed.report.findings[0].disagreements[0].level, 1);
  assert.deepEqual(parsed.issues, review.issues);
});

test("a structured review with no findings keeps its report and has no position groups", () => {
  const report = { ...reviewExample, findings: [], verdict: "ok", counts: { ...reviewExample.counts, shouldFix: 0 } };
  const empty = { ...review, report, issues: [] };
  const parsed = parseRoundtableConclusion(JSON.stringify(empty), names)!;
  assert.deepEqual(parsed, empty);
  assert.equal(roundtableSynthesisMarkdown(parsed, names.length), "```json\n" + JSON.stringify(report, null, 2) + "\n```");
});

test("a structured review rejects mismatched finding coverage and invalid actor attribution", () => {
  const [disagreement, consensus] = review.issues;
  const [firstPosition, secondPosition] = disagreement.positions;
  for (const invalid of [
    { ...review, taskType: "research" },
    { ...review, scope: [] },
    { ...review, template: "summary", overview: "Review", sections: [], issues: undefined },
    { ...review, report: { ...reviewReport, counts: { ...reviewReport.counts, block: 1 } } },
    { ...review, report: { ...reviewReport, findings: [firstFinding, firstFinding] } },
    { ...review, issues: [consensus] },
    { ...review, issues: [consensus, consensus] },
    { ...review, issues: [consensus, { ...disagreement, topic: "Unknown" }] },
    { ...review, issues: [consensus, { ...disagreement, topic: " F2 " }] },
    ...[
      [], [null], [{ ...firstPosition, view: " " }],
      [{ ...firstPosition, actors: ["Ghost"] }], [{ ...firstPosition, actors: ["Robin", "Robin"] }],
      [firstPosition, { ...secondPosition, actors: ["Robin"] }],
      [{ ...firstPosition, details: [{ actors: ["Willow"], detail: "Another actor's reason" }] }],
      [{ ...firstPosition, details: [{ actors: ["Robin", "Robin"], detail: "Duplicate actor" }] }],
      [{ ...firstPosition, details: [...firstPosition.details, { actors: ["Robin"], detail: "Duplicate detail attribution" }] }]
    ].map(positions => ({ ...review, issues: [consensus, { ...disagreement, positions }] }))
  ]) assert.equal(parseRoundtableConclusion(JSON.stringify(invalid), names), null, JSON.stringify(invalid));
  assert.equal(parseRoundtableConclusion(JSON.stringify(review), ["Robin"]), null);
  assert.equal(parseRoundtableConclusion(JSON.stringify(review), ["Robin", "Robin"]), null);
});

test("a rollout proposal and verification caveat do not invent opposition or another supporter", () => {
  const output = { taskType: "decision", template: "decision", issues: [{ topic: "Rollout sequence", positions: [{
    view: "Validate both local targets before changing Gateway integrations.", actors: ["Willow"],
    details: [{ actors: ["Willow"], detail: "Keep worker versions fixed during comparison." }]
  }] }], scope: [{ actors: ["Robin"], text: "No changes or tests were run; deployed AWS state was not verified." }],
  openQuestions: [{ actors: names, text: "Is the ingestion worker deployed elsewhere?" }] };
  const parsed = parseRoundtableConclusion(JSON.stringify(output), names)!;
  assert.ok(parsed.template !== "summary");
  assert.equal(roundtableIssueKind(parsed.issues[0], 2), "partial", "scope and questions are not votes");
  const markdown = roundtableSynthesisMarkdown(parsed, 2);
  assert.match(markdown, /Validate both local targets[\s\S]*Keep worker versions fixed/);
  assert.match(markdown, /\*\*Open questions\*\*[\s\S]*\*\*Verification scope\*\*/);
  assert.doesNotMatch(markdown, /Consensus|Disagreements/);
});

test("compatible details remain consensus while now-versus-wait remains a disagreement", () => {
  const parsed = parseRoundtableConclusion(JSON.stringify({ issues: [
    { topic: "Boundary", positions: [{ view: "Keep workers separate", actors: names,
      details: [{ actors: ["Robin"], detail: "Pin worker versions independently." }, { actors: ["Willow"], detail: "Preserve worker triggers." }] }] },
    { topic: "Timing", positions: [{ view: "Migrate now", actors: ["Robin"] }, { view: "Defer migration", actors: ["Willow"] }] }
  ] }), names)!;
  assert.ok(parsed.template !== "summary");
  assert.deepEqual(parsed.issues.map(issue => roundtableIssueKind(issue, 2)), ["consensus", "disagreement"]);
  assert.match(roundtableSynthesisMarkdown(parsed, 2), /\*\*Disagreements\*\*[\s\S]*Migrate now[\s\S]*Defer migration/);
});

test("decisions can contain only questions or scope without fabricated positions", () => {
  for (const field of ["scope", "openQuestions"] as const) {
    const output = { taskType: "decision", template: "decision", issues: [],
      [field]: [{ actors: names, text: "Deployment state remains unverified." }] };
    const parsed = parseRoundtableConclusion(JSON.stringify(output), names)!;
    assert.deepEqual(parsed, output);
    assert.doesNotMatch(roundtableSynthesisMarkdown(parsed, 2), /Consensus|Disagreements|Other points/);
    for (const invalid of [null, {}, [null], [{ actors: ["Ghost"], text: "Question" }],
      [{ actors: [], text: "Question" }], [{ actors: names, text: " " }]]) {
      assert.equal(parseRoundtableConclusion(JSON.stringify({ ...output, [field]: invalid }), names), null);
    }
    assert.equal(parseRoundtableConclusion(JSON.stringify({ ...findings, [field]: [] }), names), null);
  }
  assert.equal(parseRoundtableConclusion(JSON.stringify({ issues: [], scope: [], openQuestions: [] }), names), null);
});
