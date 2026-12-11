// Chat output, file previews and roundtable conclusions receive untrusted JSON.
// Infer the TypeScript type from the same checks used to validate that input.
type Check<T> = (value: unknown) => value is T;
type Checked<C> = C extends Check<infer T> ? T : never;

function fields<S extends Record<string, Check<unknown>>>(shape: S): Check<{ [K in keyof S]: Checked<S[K]> }> {
  return (value): value is { [K in keyof S]: Checked<S[K]> } => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.entries(shape).every(([key, check]) => check(record[key]));
  };
}

function list<T>(check: Check<T>): Check<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(check);
}

function oneOf<const T extends (string | number | null)[]>(...choices: T): Check<T[number]> {
  return (value): value is T[number] => choices.some(choice => choice === value);
}

const text = (value: unknown): value is string => typeof value === "string";
const optionalText = (value: unknown): value is string | null => value === null || text(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const rating = oneOf(1, 2, 3);
const finding = fields({
  id: text, title: text, type: oneOf("function-break", "performance", "security", "req-drift"),
  driftKind: oneOf(null, "diverges", "unagreed", "unproven", "missed-case"),
  counterexample: fields({ actor: text, state: text, action: text, expected: text, actual: text }),
  locations: list(text),
  levels: fields({
    scenario: fields({ reach: oneOf("edge", "group", "general"), function: oneOf("core", "non-core"), level: rating, reason: text }),
    exposure: fields({ kind: oneOf("leak", "destruction", "stale", "not-as-expected", "display-error"), asset: text, level: rating, reason: text }),
    longTerm: fields({ kind: oneOf("data-pollution", "data-loss", "contract-drift", "none"), asset: optionalText, level: rating, reason: text })
  }),
  evidence: fields({ level: oneOf("confirmed", "conditional"), source: list(text), unverified: optionalText }),
  priority: oneOf("block", "should-fix", "track"), action: oneOf("decide", "verify", "track", "fix"),
  actionDetail: text, disprovedIf: text,
  disagreements: list(fields({ reviewer: text, dimension: text, level: (value): value is string | number | null => optionalText(value) || typeof value === "number", reason: text }))
});

const reviewReportShape = fields({
  schemaVersion: oneOf("threadex-review.v1"), target: text, contract: fields({ status: text, source: text }),
  scopeExclusions: list(text), evidenceUsed: list(text),
  verdict: oneOf("blocked", "decide-first", "verify-first", "changes-requested", "ok"),
  counts: fields({ block: count, shouldFix: count, track: count, notes: count, dropped: count }),
  findings: list(finding), notes: list(text), acceptedRisks: list(text), ownerChecks: list(text),
  dropped: list(fields({
    title: text, reason: text,
    detail: (value): value is string | null | undefined => value === undefined || optionalText(value)
  }))
});

export type ReviewFinding = Checked<typeof finding>;
export type ReviewReport = Checked<typeof reviewReportShape>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Adapt alternate field names in saved reports before validating the full report. */
export function parseReviewReport(value: unknown): ReviewReport | null {
  if (isReviewReport(value)) return value;
  if (!isRecord(value) || value.schemaVersion !== "threadex-review.v1" || !Array.isArray(value.findings)) return null;
  const findings = value.findings.map((item: unknown) => {
    if (!isRecord(item) || !Array.isArray(item.disagreements)) return item;
    return { ...item, disagreements: item.disagreements.map((entry: unknown) =>
      isRecord(entry) && !("level" in entry) && "originalLevel" in entry
        ? { ...entry, level: entry.originalLevel } : entry) };
  });
  const dropped = Array.isArray(value.dropped) ? value.dropped.map((item: unknown) =>
    isRecord(item) && !("title" in item) && typeof item.id === "string" && item.id.trim()
      ? { ...item, title: item.id } : item) : value.dropped;
  const normalized = { ...value, findings, dropped };
  return isReviewReport(normalized) ? normalized : null;
}

export function isReviewReport(value: unknown): value is ReviewReport {
  if (!reviewReportShape(value)) return false;
  const { counts, findings } = value;
  return new Set(findings.map(item => item.id)).size === findings.length
    && counts.block === findings.filter(item => item.priority === "block").length
    && counts.shouldFix === findings.filter(item => item.priority === "should-fix").length
    && counts.track === findings.filter(item => item.priority === "track").length
    && counts.notes === value.notes.length && counts.dropped === value.dropped.length;
}
