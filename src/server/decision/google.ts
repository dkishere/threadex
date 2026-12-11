import { postDecision, scoreLevels, usageFrom, type HttpOptions } from "./http";
import { record } from "./policy";
import type { DecisionAnswer, DecisionBackend, DecisionRequest, DecisionResult } from "./types";

export const GOOGLE_DECISION_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";
export const GOOGLE_DECISION_MODEL = "gemini-decision-1";

export function googleBackend(options: HttpOptions): DecisionBackend {
  return {
    id: "google",
    supports: { kinds: ["predicate", "choice", "score"], multiQuestion: true },
    decide: req => postDecision(
      "google",
      req,
      options,
      GOOGLE_DECISION_ENDPOINT,
      {
        model: GOOGLE_DECISION_MODEL,
        input: req.state,
        questions: Object.fromEntries(req.questions.map(q => [q.id, {
          type: q.kind === "predicate" ? "noul" : q.kind,
          instructions: q.instructions,
          ...(q.kind === "choice" ? { criteria: q.options } : q.kind === "score" ? { criteria: scoreLevels(q) } : {})
        }]))
      },
      body => googleResult(req, body),
      apiKey => ({ "x-goog-api-key": apiKey })
    )
  };
}

/** Pure protocol mapping; common policy validates the projected answers. */
export function googleResult(req: DecisionRequest, body: Record<string, unknown>): DecisionResult {
  const raw = record(body.answers);
  const usage = usageFrom(body.usage);
  if (!raw) return { ok: false, attempts: [{ backend: "google", reason: "invalid_response" }], ...(usage ? { usage } : {}) };
  const answers = Object.fromEntries(req.questions.map(q => {
    const a = Object.hasOwn(raw, q.id) ? record(raw[q.id]) : undefined;
    const expectedType = q.kind === "predicate" ? "noul" : q.kind;
    if (!a || (a.type !== undefined && a.type !== expectedType)) return [q.id, {}];
    if (q.kind === "predicate") return [q.id, { kind: q.kind, probability: a.noul }];
    if (q.kind === "choice") {
      return [q.id, {
        kind: q.kind,
        choice: a.choice,
        confidence: a.confidence,
        ...(a.probabilities !== undefined ? { probabilities: a.probabilities } : {})
      }];
    }
    return [q.id, {
      kind: q.kind,
      score: typeof a.score === "number" ? q.min + a.score / (scoreLevels(q).length - 1) * (q.max - q.min) : undefined,
      ...(a.confidence !== undefined ? { confidence: a.confidence } : {})
    }];
  })) as Record<string, DecisionAnswer>;
  return { ok: true, backend: "google", model: GOOGLE_DECISION_MODEL, calibrated: true, answers, latencyMs: 0, ...(usage ? { usage } : {}) };
}
