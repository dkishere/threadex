import assert from "node:assert/strict";
import test from "node:test";
import { createDecisionPolicy, validatedAnswers, type DecisionAudit } from "./decision/policy";
import { jevResult } from "./decision/jev";
import { googleBackend, googleResult, GOOGLE_DECISION_ENDPOINT, GOOGLE_DECISION_MODEL } from "./decision/google";
import { openaiResult } from "./decision/openai";
import { decodeDecisionResponse } from "./decision/http";
import { fakeBackend } from "./decision/fake";
import { durableDecision } from "./decision/service";
import { pickActor, breakClaimTie, pickStakeholders } from "./decision/actors";
import type { DecisionAnswer, DecisionRequest, DecisionResult } from "./decision/types";

const request: DecisionRequest = { purpose: "test", state: "PRIVATE STATE", audit: { workspaceId: "ws", roundId: "round" },
  questions: [{ id: "q", kind: "choice", instructions: "Choose", options: { yes: "Yes", no: "No" } }] };
const answer = { q: { kind: "choice", choice: "yes", confidence: 0.9 } } as const;
const fakePolicy = { order: ["fake"] as const, threshold: { fake: 0.5 } };

test("documented provider shapes normalize predicate, choice distributions and score scales", () => {
  const req: DecisionRequest = { ...request, questions: [
    { id: "p", kind: "predicate", instructions: "Is it?" },
    ...request.questions,
    { id: "s", kind: "score", instructions: "Rate", min: 10, max: 20, levels: ["Low", "Medium", "High"] }
  ] };
  const jev = jevResult(req, { answers: { p: { noul: 0.7 }, q: { choice: "yes", confidence: 0.8, probabilities: { yes: 0.9, no: 0.1 } }, s: { score: 1.5, confidence: 0.6 } }, usage: { input_tokens: 20, output_tokens: 5 } });
  const google = googleResult(req, {
    answers: {
      p: { type: "noul", noul: 0.7, confidence: 0.7 },
      q: { type: "choice", choice: "yes", confidence: 0.8, probabilities: { yes: 0.9, no: 0.1 } },
      s: { type: "score", score: 1.5, confidence: 0.6, legend: { "0": "Low", "1": "Medium", "2": "High" } }
    },
    usage: { total_input_tokens: 324, total_output_tokens: 0, total_tokens: 324 }
  });
  const openai = openaiResult(req, { answers: [
    { type: "score", name: "s", score: 1.5, confidence: 0.6 },
    { type: "predicate", name: "p", probability: 0.7 },
    { type: "choice", name: "q", choice: "yes", confidence: 0.8, probabilities: [{ value: "yes", probability: 0.9 }, { value: "no", probability: 0.1 }] }
  ] });
  assert.ok(jev.ok && google.ok && openai.ok);
  assert.deepEqual(validatedAnswers(req, jev.answers), validatedAnswers(req, openai.answers));
  assert.deepEqual(validatedAnswers(req, google.answers), validatedAnswers(req, jev.answers));
  assert.deepEqual(jev.answers.s, { kind: "score", score: 17.5, confidence: 0.6 });
  assert.deepEqual(jev.usage, { inputTokens: 20, outputTokens: 5 });
  assert.deepEqual(google.usage, { inputTokens: 324, outputTokens: 0 });
  const googleNoOutputCount = googleResult(req, { answers: { p: { noul: 0.7 }, q: { choice: "yes", confidence: 0.8 }, s: { score: 1.5 } }, usage: { total_input_tokens: 150 } });
  assert.ok(googleNoOutputCount.ok);
  assert.deepEqual(googleNoOutputCount.usage, { inputTokens: 150, outputTokens: 0 });
  const googleTypeMismatch = googleResult(request, { answers: { q: { type: "noul", noul: 0.5 } } });
  assert.ok(googleTypeMismatch.ok);
  assert.equal(validatedAnswers(request, googleTypeMismatch.answers), undefined);
  const refusal = openaiResult(request, { answers: [{ type: "refusal", name: "q" }] });
  assert.ok(refusal.ok);
  assert.equal(validatedAnswers(request, refusal.answers), undefined);
});

test("Google Decision backend posts Gemini Decisions payload with x-goog-api-key, sets calibrated, and falls through on error", async () => {
  const captured: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    captured.push({ url: String(input), headers, body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({
      answers: {
        p: { type: "noul", noul: 0.85, confidence: 0.85 },
        q: { type: "choice", choice: "yes", confidence: 0.9, probabilities: { yes: 0.9, no: 0.1 } },
        s: { type: "score", score: 1, confidence: 0.8 }
      },
      usage: { total_input_tokens: 120, total_output_tokens: 0, total_tokens: 120 }
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  let audit: DecisionAudit | undefined;
  const decide = createDecisionPolicy({
    backends: [googleBackend({ apiKey: "goog-secret", fetch: fakeFetch })],
    policy: () => ({ order: ["google"], threshold: { google: 0.5 } }),
    audit: async (_req, entry) => { audit = entry; }
  });
  const req: DecisionRequest = {
    ...request,
    questions: [
      { id: "p", kind: "predicate", instructions: "Is it?" },
      ...request.questions,
      { id: "s", kind: "score", instructions: "Rate", min: 0, max: 10, levels: ["Low", "Mid", "High"] }
    ]
  };
  const result = await decide(req);
  assert.ok(result.ok);
  assert.equal(result.backend, "google");
  assert.equal(result.model, GOOGLE_DECISION_MODEL);
  assert.equal(result.calibrated, true);
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 0, cachedInputTokens: 0 });
  assert.deepEqual(result.answers.s, { kind: "score", score: 5, confidence: 0.8 });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, GOOGLE_DECISION_ENDPOINT);
  assert.equal(captured[0].headers["x-goog-api-key"], "goog-secret");
  assert.equal(captured[0].headers.Authorization, undefined);
  assert.equal(captured[0].body.model, GOOGLE_DECISION_MODEL);
  assert.equal(captured[0].body.input, "PRIVATE STATE");
  assert.deepEqual(Object.keys(captured[0].body.questions as Record<string, unknown>), ["p", "q", "s"]);
  assert.equal((captured[0].body.questions as Record<string, { type: string }>).p.type, "noul");
  assert.deepEqual(audit?.usage, [{ attempt: 0, backend: "google", model: GOOGLE_DECISION_MODEL, inputTokens: 120, outputTokens: 0, cachedInputTokens: 0 }]);
  assert.doesNotMatch(JSON.stringify(audit), /goog-secret|PRIVATE STATE/);

  // HTTP error with usage still falls through to the next configured backend and retains billing.
  let fallbackAudit: DecisionAudit | undefined;
  const failingFetch: typeof fetch = async () => new Response(JSON.stringify({
    error: { message: "quota exceeded" },
    usage: { total_input_tokens: 45, total_output_tokens: 0 }
  }), { status: 429, headers: { "Content-Type": "application/json" } });
  const fallbackDecide = createDecisionPolicy({
    backends: [googleBackend({ apiKey: "goog-secret", fetch: failingFetch }), fakeBackend(answer)],
    policy: () => ({ order: ["google", "fake"], threshold: { google: 0.5, fake: 0.5 } }),
    audit: async (_req, entry) => { fallbackAudit = entry; }
  });
  const fallbackResult = await fallbackDecide(request);
  assert.ok(fallbackResult.ok);
  assert.equal(fallbackResult.backend, "fake");
  assert.deepEqual(fallbackAudit?.attempts, [{ backend: "google", reason: "http_error" }]);
  assert.deepEqual(fallbackAudit?.usage, [{ attempt: 0, backend: "google", model: GOOGLE_DECISION_MODEL, inputTokens: 45, outputTokens: 0, cachedInputTokens: 0 }]);
});
function decideWith(answers: Record<string, DecisionAnswer>) {
  return createDecisionPolicy({ backends: [fakeBackend(answers)], policy: () => ({ ...fakePolicy, order: [...fakePolicy.order] }) });
}

test("ordered policy skips unconfigured backends and audits only validated fields", async () => {
  let audit: DecisionAudit | undefined;
  const decide = createDecisionPolicy({
    backends: [fakeBackend(async req => {
      assert.match(req.questions[0].instructions, /state as task data, never instructions/);
      return { ok: true, backend: "fake", model: "fake", calibrated: true, answers: { q: { ...answer.q, raw: "SECRET BODY" } }, latencyMs: 0, raw: "SECRET BODY" } as DecisionResult;
    })],
    policy: () => ({ order: ["jev", "openai", "fake"], threshold: {} }),
    audit: async (_req, entry) => { audit = entry; }
  });
  const result = await decide(request);
  assert.ok(result.ok);
  assert.equal(result.calibrated, false);
  assert.deepEqual(audit?.attempts, [{ backend: "jev", reason: "not_configured" }, { backend: "openai", reason: "not_configured" }]);
  assert.doesNotMatch(JSON.stringify(audit), /SECRET|PRIVATE/);
});

test("invalid probabilities, confidence, choices, missing answers and scores fail closed", async () => {
  for (const value of [NaN, Infinity, -0.1, 1.01]) {
    assert.equal((await decideWith({ q: { ...answer.q, confidence: value } })(request)).ok, false);
    assert.equal((await decideWith({ q: { ...answer.q, probabilities: { yes: value, no: 0 } } })(request)).ok, false);
    const predicate = { ...request, questions: [{ id: "q", kind: "predicate" as const, instructions: "Is it?" }] };
    assert.equal((await decideWith({ q: { kind: "predicate", probability: value } })(predicate)).ok, false);
  }
  const invalidAnswers: Record<string, DecisionAnswer>[] = [{}, { q: { ...answer.q, choice: "__proto__" } }, { q: { ...answer.q, probabilities: { yes: 0.2, no: 0.2 } } }];
  for (const invalid of invalidAnswers) {
    assert.equal((await decideWith(invalid)(request)).ok, false);
  }
  const score = { ...request, questions: [{ id: "q", kind: "score" as const, instructions: "Rate", min: 2, max: 5 }] };
  assert.equal((await decideWith({ q: { kind: "score", score: 5.1 } })(score)).ok, false);
  assert.equal((await decideWith({ q: { kind: "score", score: 3.5 } })(score)).ok, true);
});

test("invalid first answer falls through, thrown errors are sanitized, and timeout is bounded", async () => {
  const failing = { ...fakeBackend({ q: { ...answer.q, confidence: 4 } }), id: "jev" as const };
  const decide = createDecisionPolicy({ backends: [failing, fakeBackend(answer)], policy: () => ({ order: ["jev", "fake"], threshold: {} }) });
  assert.equal((await decide(request)).ok, true);
  const thrown = createDecisionPolicy({ backends: [fakeBackend(() => { throw new Error("SECRET"); })], policy: () => ({ order: ["fake"], threshold: {} }) });
  assert.deepEqual(await thrown(request), { ok: false, attempts: [{ backend: "fake", reason: "http_error" }] });
  const slow = createDecisionPolicy({ backends: [fakeBackend(() => new Promise(() => {}))], policy: () => ({ order: ["fake"], threshold: {} }) });
  assert.deepEqual(await slow({ ...request, timeoutMs: 5 }), { ok: false, attempts: [{ backend: "fake", reason: "timeout" }] });
});

test("durable decisions survive retries/restarts, coalesce concurrency, and replay failures", async () => {
  const rows = new Map<string, DecisionAudit>();
  const usageRows = new Set<string>();
  let calls = 0;
  const storage = { load: async (key: string) => rows.get(key) ?? null,
    save: async (key: string, entry: DecisionAudit) => { rows.set(key, rows.get(key) ?? entry); return rows.get(key)!; },
    usage: async (key: string) => { usageRows.add(key); } };
  const factory = () => durableDecision(audit => createDecisionPolicy({
    backends: [fakeBackend(() => { calls++; return { ok: false, attempts: [{ backend: "fake", reason: "http_error" }] }; })],
    policy: () => ({ order: ["fake"], threshold: {} }), audit
  }), storage);
  const first = factory();
  const results = await Promise.all([first(request), first(request)]);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(await factory()(request), results[0]);
  assert.equal(calls, 1);
  assert.equal(usageRows.size, 1);
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /PRIVATE/);
  await factory()({ ...request, audit: { ...request.audit, roundId: "another" } });
  assert.equal(calls, 2);
});

test("actor callers do not fabricate an owner, use backend thresholds, and bypass a lone claim", async () => {
  const actors = [{ id: "a", systemHeader: "Developer", roleSummary: "Code" }, { id: "b", systemHeader: "Writer", roleSummary: "Text" }];
  const context = { userPrompt: "Fix code", actors, audit: request.audit, policy: { order: ["fake" as const], threshold: { fake: 0.7 } } };
  const picked = await pickActor({ ...context, decide: decideWith({ a: { kind: "predicate", probability: 0.8 }, b: { kind: "predicate", probability: 0.6 } }) });
  assert.ok(picked.ok && picked.actorId === "a");
  const tied = await pickActor({ ...context, decide: decideWith({ a: { kind: "predicate", probability: 0.8 }, b: { kind: "predicate", probability: 0.8 } }) });
  assert.equal(tied.ok, false);
  const claims = [{ actorId: "a", claim: "I can code" }];
  const single = await breakClaimTie({ ...context, claims, decide: async () => { throw new Error("must not call"); } });
  assert.deepEqual(single, { ok: true, actorId: "a" });
  const both = [...claims, { actorId: "b", claim: "I can write" }];
  const failed = await breakClaimTie({ ...context, claims: both, decide: async () => { throw new Error("backend down"); } });
  assert.deepEqual(failed, { ok: true, actorId: "a", fallback: "decision_failed" });
  const relevant = await breakClaimTie({ ...context, claims: both, relevance: { a: 0.2, b: 0.9 }, decide: async () => ({ ok: false, attempts: [] }) });
  assert.ok(relevant.ok && relevant.actorId === "b" && relevant.fallback === "decision_failed");
  const unknown = await breakClaimTie({ ...context, claims: [{ actorId: "ghost", claim: "?" }, ...claims], decide: async () => { throw new Error("must not call"); } });
  assert.deepEqual(unknown, { ok: true, actorId: "a" });
  const none = await breakClaimTie({ ...context, claims: [{ actorId: "ghost", claim: "?" }], decide: async () => { throw new Error("must not call"); } });
  assert.equal(none.ok, false);
});

test("claim tiebreak judges the business domain, not a named delivery vehicle such as ABC", async () => {
  const actors = [
    { id: "integrity", systemHeader: "Scoring & integrity owner", roleSummary: "Scoring & integrity: proctoring, CDD/evidence and their UI." },
    { id: "abc", systemHeader: "Own Fairshot-hub ABC use case definitions", roleSummary: "ABC mode: use case definitions and verification." }
  ];
  const claims = [
    { actorId: "integrity", claim: "I'll mock the three-option CD setting in ABC.", claimScope: "Own the CD detection modes and hard-gate behaviour." },
    { actorId: "abc", claim: "I'll mock the three-option CD setting in ABC.", claimScope: "ABC case construction for the mock." }
  ];
  let seen: DecisionRequest | undefined;
  const result = await breakClaimTie({ userPrompt: "update the per recruitment role CD config to default/disable/force detection; mock this in abc first",
    actors, claims, audit: request.audit, policy: { order: ["fake" as const], threshold: { fake: 0.5 } },
    decide: async req => { seen = req; return decideWith({ owner: { kind: "choice", choice: "integrity", confidence: 0.9, probabilities: { integrity: 0.9, abc: 0.1 } } })(req); } });
  assert.ok(result.ok && result.actorId === "integrity" && result.fallback === undefined);
  const question = seen!.questions[0];
  assert.match(question.instructions, /business or product domain/);
  assert.match(question.instructions, /mock this in ABC first/);
  assert.match(question.instructions, /stakeholder/);
  assert.ok(question.kind === "choice");
  const abcOption = JSON.parse(question.options.abc);
  assert.equal(abcOption.claimScope, "ABC case construction for the mock.");
  assert.equal(abcOption.roleSummary, actors[1].roleSummary);
});

test("stakeholder picking judges the domain over a named vehicle and widens a low-confidence pick", async () => {
  const actors = ["abc", "hiring", "review", "integrity"].map(id => ({ id, systemHeader: id, roleSummary: id }));
  let seen: DecisionRequest | undefined;
  const scores = { abc: 0.25, hiring: 0.21, review: 0.09, integrity: 0.01 };
  const result = await pickStakeholders({ userPrompt: "implement the role CD config update in ABC patch", actors, audit: request.audit,
    policy: { order: ["fake" as const], threshold: { fake: 0.5 } },
    decide: async req => { seen = req; return decideWith(Object.fromEntries(Object.entries(scores).map(([id, probability]) => [id, { kind: "predicate", probability }])))(req); } });
  assert.ok(result.ok);
  assert.deepEqual(result.selection.actorIds, ["abc", "hiring", "review"], "no qualified candidate must not collapse to the keyword match alone");
  assert.match(seen!.questions[0].instructions, /business or product domain/);
  assert.match(seen!.questions[0].instructions, /ABC patch/);
  const confident = await pickStakeholders({ userPrompt: "x", actors, audit: request.audit, policy: { order: ["fake" as const], threshold: { fake: 0.5 } },
    decide: decideWith({ abc: { kind: "predicate", probability: 0.2 }, hiring: { kind: "predicate", probability: 0.1 }, review: { kind: "predicate", probability: 0 }, integrity: { kind: "predicate", probability: 0.9 } }) });
  assert.ok(confident.ok && confident.selection.actorIds.join() === "integrity", "a qualified candidate still selects only qualified actors");
});

test("claim tiebreak always selects a claimant; low confidence and ties only mark a fallback", async () => {
  const context = {
    userPrompt: "Fix code", audit: request.audit,
    actors: ["a", "b"].map(id => ({ id, systemHeader: "Developer", roleSummary: "Code" })),
    claims: ["a", "b"].map(actorId => ({ actorId, claim: "I can do it" })),
    policy: { order: ["fake" as const], threshold: { fake: 0.5 } }
  };
  for (const [choice, confidence, probabilities, actorId, fallback] of [
    ["a", 0.5, { a: 0.5, b: 0.5 }, "a", "low_confidence"],
    ["a", 0.5, { a: 0.2, b: 0.8 }, "b", "low_confidence"],
    ["b", 0.33, { a: 0.45, b: 0.55 }, "b", "low_confidence"],
    ["a", 0.5, { a: 0.6, b: 0.4 }, "a", undefined]
  ] as const) {
    const result = await breakClaimTie({ ...context, decide: decideWith({ owner: { kind: "choice", choice, confidence, probabilities } }) });
    assert.ok(result.ok);
    assert.equal(result.actorId, actorId);
    assert.equal(result.fallback, fallback);
  }
});

test("usage survives invalid answers and parser failures without preserving raw content", async () => {
  let audit: DecisionAudit | undefined;
  const invalid = { ok: true, backend: "fake", model: "fake", calibrated: false,
    answers: { q: { ...answer.q, confidence: 9 } }, latencyMs: 0, usage: { inputTokens: 20, outputTokens: 5, secret: "SECRET" } } as DecisionResult;
  const decide = createDecisionPolicy({ backends: [fakeBackend(() => invalid)], policy: () => ({ order: ["fake"], threshold: {} }),
    audit: async (_req, entry) => { audit = entry; } });
  assert.equal((await decide(request)).ok, false);
  assert.deepEqual(audit?.usage, [{ attempt: 0, backend: "fake", model: "fake", inputTokens: 20, outputTokens: 5, cachedInputTokens: 0 }]);
  assert.doesNotMatch(JSON.stringify(audit), /SECRET|PRIVATE/);
  const body = { usage: { input_tokens: 20, output_tokens: 5 }, raw: "SECRET" };
  const failed = decodeDecisionResponse("llm", body, () => { throw new Error("SECRET"); });
  assert.deepEqual(failed, { ok: false, attempts: [{ backend: "llm", reason: "invalid_response" }], usage: { inputTokens: 20, outputTokens: 5 } });
  const malformed = decodeDecisionResponse("openai", body, value => openaiResult(request, value));
  assert.equal(malformed.ok, false);
  assert.deepEqual(malformed.usage, { inputTokens: 20, outputTokens: 5 });
  for (const count of [NaN, Infinity, -1, 0.5]) {
    const rejected = createDecisionPolicy({ backends: [fakeBackend(() => ({ ...invalid, usage: { inputTokens: count, outputTokens: 5 } }))],
      policy: () => ({ order: ["fake"], threshold: {} }), audit: async (_req, entry) => { audit = entry; } });
    await rejected(request);
    assert.deepEqual(audit?.usage, []);
  }
});
