import { useId, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, ClipboardList } from "lucide-react";
import { roundtableIssueKind, type RoundtableIssueKind, type RoundtableSynthesis } from "../roundtable";
import type { ReviewFinding, ReviewReport } from "./reviewReport";
import { ReviewLocationLink } from "./MarkdownContent";

const priorityLabels = { block: "Block", "should-fix": "Should fix", track: "Track" };
const typeLabels = {
  "function-break": "Broken functionality",
  performance: "Performance",
  security: "Security",
  "req-drift": "Requirement drift"
};
const actionLabels = { fix: "Fix", verify: "Verify", decide: "Decide", track: "Track" };
const evidenceLabels = { confirmed: "Confirmed", conditional: "Conditional" };
const verdictLabels = {
  blocked: "Blocked", "decide-first": "Decide first", "verify-first": "Verify first",
  "changes-requested": "Changes requested", ok: "OK"
};
const sortLabels = {
  report: "Report order", exposure: "Highest exposure", scenario: "Highest scenario impact",
  longTerm: "Highest long-term impact", id: "Finding ID"
};
const agreementLabels: Record<RoundtableIssueKind, string> = {
  consensus: "Consensus", disagreement: "Disagreement", partial: "Partial"
};

type ReviewerPositions = RoundtableSynthesis["issues"][number]["positions"];
type FindingAgreement = { kind: RoundtableIssueKind; positions: ReviewerPositions; reportingReviewers: string[]; missingReviewers: string[] };
type RoundtableReviewers = { issues: RoundtableSynthesis["issues"]; completedReviewers: string[] };

// Reviewers use inline backticks for code and paths in otherwise plain prose.
function reviewText(value: string) {
  return value.split(/(`[^`\n]+`)/g).map((part, index) =>
    part.length > 2 && part.startsWith("`") && part.endsWith("`")
      ? <code key={index}>{part.slice(1, -1)}</code>
      : part
  );
}

function TextList({ items }: { items: string[] }) {
  return <ul>{items.map((item, index) => <li key={index}>{reviewText(item)}</li>)}</ul>;
}

const riskDimensions = { scenario: "Affected scenario", exposure: "Exposure risk", longTerm: "Long-term impact" } as const;
const dimensionKeys = ["scenario", "exposure", "longTerm"] as const;
const riskLevels = [1, 2, 3] as const;
const exposureLabels = {
  leak: "Data leak", destruction: "Data destruction", stale: "Stale data",
  "not-as-expected": "Wrong result", "display-error": "Display error"
} satisfies Record<ReviewFinding["levels"]["exposure"]["kind"], string>;
const longTermLabels = {
  "data-pollution": "Data pollution", "data-loss": "Data loss", "contract-drift": "Contract drift", none: "None"
} satisfies Record<ReviewFinding["levels"]["longTerm"]["kind"], string>;

function scenarioSummary(scenario: ReviewFinding["levels"]["scenario"]) {
  switch (scenario.reach) {
    case "edge": return "Rare case";
    case "group": return "Specific group";
    case "general": return scenario.function === "core" ? "Core workflow" : "Common workflow";
  }
}

function ScoreMeter({ level }: { level: number }) {
  return <span className="review-score-meter" data-level={level}>
    <span className="review-meter-ticks" aria-hidden="true">{riskLevels.map(tick =>
      <i key={tick} data-filled={tick <= level} />)}</span>
    <b>{level}/3</b>
  </span>;
}

function RiskOverview({ findings }: { findings: ReviewFinding[] }) {
  if (!findings.length) return null;
  return <section className="review-risk-overview" aria-label="Risk profile">
    <h3>Risk profile <small>{findings.length} {findings.length === 1 ? "finding" : "findings"}</small></h3>
    <div className="review-risk-charts">{dimensionKeys.map(key => {
      const counts = [0, 0, 0];
      for (const finding of findings) counts[finding.levels[key].level - 1]++;
      return <div key={key} className="review-risk-chart">
        <strong>{riskDimensions[key]}</strong>
        <div className="review-distribution" aria-hidden="true">{riskLevels.map(level =>
          counts[level - 1] > 0 && <i key={level} data-level={level} style={{ flexGrow: counts[level - 1] }} />)}</div>
        <div className="review-risk-legend">{riskLevels.map(level =>
          <span key={level} data-level={level}>L{level} · {counts[level - 1]}</span>)}</div>
      </div>;
    })}</div>
  </section>;
}

function RiskDimension({ label, level, scope, reason }: {
  label: string;
  level: number;
  scope: string;
  reason: string;
}) {
  return <div className="review-risk-dimension">
    <dt><span>{label}</span><ScoreMeter level={level} /></dt>
    <dd><span className="review-risk-scope">{scope}</span>{reviewText(reason)}</dd>
  </div>;
}

const comparisonLabels = new Map(Object.entries({
  ...riskDimensions, "scenario.reach": "Scenario reach", "scenario.function": "Workflow",
  priority: "Priority", action: "Next action", actionDetail: "Proposed action"
}));
const scenarioComparisonLabels = new Map(Object.entries({
  edge: "Edge case", group: "Specific group", general: "General use", core: "Core workflow", "non-core": "Non-core workflow"
}));

function ReviewerAgreement({ agreement, disagreements }: {
  agreement: FindingAgreement; disagreements: ReviewFinding["disagreements"];
}) {
  const reviewers = [...new Set([...agreement.positions.flatMap(position => position.actors), ...disagreements.map(entry => entry.reviewer)])];
  const disputedDimensions = [...new Set(disagreements.map(entry => entry.dimension))];
  const compare = disputedDimensions.length > 0 || agreement.positions.length > 1;
  return <section className="review-agreement-positions">
    <h4>Reviewer positions</h4>
    {compare ? <div className="review-comparison-scroll" tabIndex={0} role="region" aria-label="Reviewer comparison">
      <table className="review-comparison" aria-label="Reviewer positions">
        <thead><tr><th scope="col">Assessment</th>{reviewers.map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
        <tbody>{disputedDimensions.map(dimension => {
          const entries = disagreements.filter(entry => entry.dimension === dimension);
          const valuesDiffer = new Set(entries.filter(entry => entry.level !== null).map(entry => String(entry.level))).size > 1;
          return <tr className="review-disputed-row" key={dimension}>
            <th scope="row">{comparisonLabels.get(dimension) ?? dimension}
              <small>{valuesDiffer ? "Ratings differ" : "Recorded dissent"}</small></th>
            {reviewers.map(name => {
              const ratings = entries.filter(entry => entry.reviewer === name);
              return <td key={name}>{ratings.length ? ratings.map((entry, index) => <div key={index}>
                {dimensionKeys.some(key => key === dimension) && /^[123]$/.test(String(entry.level))
                  ? <ScoreMeter level={Number(entry.level)} /> : <strong>{
                    entry.level === null ? "Not rated" : dimension.startsWith("scenario") ? scenarioComparisonLabels.get(String(entry.level)) ?? entry.level : entry.level
                  }</strong>}
                <p>{reviewText(entry.reason)}</p>
              </div>) : <span className="review-unrated">Not recorded</span>}</td>;
            })}
          </tr>;
        })}
        <tr><th scope="row">Position{agreement.positions.length > 1 && <small>Views differ</small>}</th>
          {reviewers.map(name => <td key={name}>{agreement.positions.filter(position => position.actors.includes(name)).map(position =>
            <div key={position.view}><p>{reviewText(position.view)}</p>
              {position.details?.filter(detail => detail.actors.includes(name)).map((detail, index) =>
                <p key={index}>{reviewText(detail.detail)}</p>)}</div>
          )}{!agreement.positions.some(position => position.actors.includes(name)) && "Not recorded"}</td>)}
        </tr></tbody>
      </table>
    </div> : <ul>{agreement.positions.map(position => <li key={position.view}>
      <strong>{position.actors.join(", ")}</strong>
      <p>{reviewText(position.view)}</p>
      {position.details?.length ? <ul>{position.details.map(detail => <li key={JSON.stringify(detail.actors)}>
        <strong>{detail.actors.join(", ")}</strong>
        <p>{reviewText(detail.detail)}</p>
      </li>)}</ul> : null}
    </li>)}</ul>}
    {agreement.missingReviewers.length > 0 &&
      <p className="review-missing-reviewers">No position recorded for {agreement.missingReviewers.join(", ")}.</p>}
  </section>;
}

function FindingDetails({ finding, agreement, target }: {
  finding: ReviewFinding; agreement?: FindingAgreement; target: string;
}) {
  const { counterexample, evidence, levels } = finding;
  const riskSummaries = {
    scenario: scenarioSummary(levels.scenario),
    exposure: exposureLabels[levels.exposure.kind],
    longTerm: longTermLabels[levels.longTerm.kind]
  };
  return <details className="review-finding">
    <summary>
      <ChevronRight className="review-disclosure-icon" size={16} aria-hidden="true" />
      <span className="review-finding-heading">
        <span className="review-finding-meta">
          <span className="review-finding-id">{finding.id}</span>
          <span className="review-priority" data-priority={finding.priority}>{priorityLabels[finding.priority]}</span>
          <b>{actionLabels[finding.action]}</b>
          <span>{typeLabels[finding.type]}{finding.driftKind && ` · ${finding.driftKind}`}</span>
          <span>{evidenceLabels[evidence.level]} evidence</span>
          {agreement && <span className="review-agreement" data-agreement={agreement.kind}>{agreementLabels[agreement.kind]}</span>}
          {agreement && <>
            <span className="review-reporter-count">{agreement.reportingReviewers.length}/{agreement.reportingReviewers.length + agreement.missingReviewers.length} reported</span>
            {agreement.reportingReviewers.map(name => <span className="review-reporter-tag" key={name}>{name}</span>)}
          </>}
        </span>
        <strong className="review-finding-title">{reviewText(finding.title)}</strong>
        <span className="review-risk-summary">{dimensionKeys.map(key =>
          <span key={key}>
            <span>{riskDimensions[key]}</span>
            <ScoreMeter level={levels[key].level} />
            <strong>{riskSummaries[key]}</strong>
          </span>
        )}</span>
      </span>
    </summary>
    <div className="review-finding-body">
      {agreement && <ReviewerAgreement agreement={agreement} disagreements={finding.disagreements} />}
      <div className="review-next-action">
        <h4>Next action · {actionLabels[finding.action]}</h4>
        <p>{reviewText(finding.actionDetail)}</p>
      </div>
      <section>
        <h4>Counterexample</h4>
        <dl className="review-facts">
          <dt>Expected</dt><dd>{reviewText(counterexample.expected)}</dd>
          <dt>Actual</dt><dd>{reviewText(counterexample.actual)}</dd>
        </dl>
      </section>
      <section>
        <h4>Risk assessment</h4>
        <dl className="review-risk-grid">
          <RiskDimension label={riskDimensions.scenario} level={levels.scenario.level}
            scope={`${levels.scenario.reach} reach · ${levels.scenario.function} function`} reason={levels.scenario.reason} />
          <RiskDimension label={riskDimensions.exposure} level={levels.exposure.level}
            scope={levels.exposure.asset || riskSummaries.exposure} reason={levels.exposure.reason} />
          <RiskDimension label={riskDimensions.longTerm} level={levels.longTerm.level}
            scope={levels.longTerm.asset || riskSummaries.longTerm} reason={levels.longTerm.reason} />
        </dl>
      </section>
      <section>
        <h4>Evidence</h4>
        <dl className="review-facts">
          <dt>Confidence</dt><dd>{evidenceLabels[evidence.level]}</dd>
          {evidence.source.length > 0 && <><dt>Sources</dt><dd>{evidence.source.join(", ")}</dd></>}
          {evidence.unverified && <><dt>Unverified</dt><dd>{reviewText(evidence.unverified)}</dd></>}
          <dt>Disproved if</dt><dd>{reviewText(finding.disprovedIf)}</dd>
        </dl>
      </section>
      {finding.locations.length > 0 && <section>
        <h4>Locations</h4>
        <ul className="review-locations">{finding.locations.map((location, index) =>
          <li key={index}><ReviewLocationLink location={location} target={target} /></li>)}</ul>
      </section>}
      {!agreement && finding.disagreements.length > 0 && <section>
        <h4>Reviewer disagreements</h4>
        <ul>{finding.disagreements.map((item, index) => <li key={index}>
          <strong>{item.reviewer}</strong> · {item.dimension} · {item.level ?? "Not rated"}<br />{reviewText(item.reason)}
        </li>)}</ul>
      </section>}
    </div>
  </details>;
}

function ReportSection({ label, count, children }: { label: string; count?: number; children: ReactNode }) {
  return <details className="review-section">
    <summary>
      <ChevronRight className="review-disclosure-icon" size={16} aria-hidden="true" />
      <strong>{label}</strong>{count !== undefined && <span>{count}</span>}
    </summary>
    <div className="review-section-body">{children}</div>
  </details>;
}

function FilterSelect({ label, value, options, onChange, allLabel }: {
  label: string; value: string; options: Record<string, string>; onChange: (value: string) => void; allLabel?: string;
}) {
  const selectId = useId();
  return <div className="review-select">
    <label htmlFor={selectId}>{label}</label>
    <select id={selectId} value={value} onChange={event => onChange(event.currentTarget.value)}>
      {allLabel && <option value="">{allLabel}</option>}
      {Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </div>;
}

export function ReviewFindingsPanel({ report, roundtable }: { report: ReviewReport; roundtable?: RoundtableReviewers }) {
  const allPrioritiesButton = useRef<HTMLButtonElement>(null);
  const [priority, setPriority] = useState("");
  const [action, setAction] = useState("");
  const [type, setType] = useState("");
  const [evidence, setEvidence] = useState("");
  const [agreement, setAgreement] = useState("");
  const [order, setOrder] = useState("report");
  const agreementByFinding = new Map<string, FindingAgreement>();
  if (roundtable) {
    for (const issue of roundtable.issues) {
      const respondents = new Set(issue.positions.flatMap(position => position.actors));
      const missingReviewers = roundtable.completedReviewers.filter(name => !respondents.has(name));
      agreementByFinding.set(issue.topic, {
        positions: issue.positions, missingReviewers,
        reportingReviewers: roundtable.completedReviewers.filter(name => respondents.has(name)),
        kind: roundtableIssueKind(issue, roundtable.completedReviewers.length)
      });
    }
  }
  const filtered = Boolean(priority || action || type || evidence || agreement);
  const findings = report.findings.filter(item =>
    (!priority || item.priority === priority) && (!action || item.action === action)
    && (!type || item.type === type) && (!evidence || item.evidence.level === evidence)
    && (!agreement || agreementByFinding.get(item.id)?.kind === agreement)
  );
  if (order === "id") findings.sort((left, right) => left.id.localeCompare(right.id, undefined, { numeric: true }));
  if (order === "scenario" || order === "exposure" || order === "longTerm") {
    findings.sort((left, right) => right.levels[order].level - left.levels[order].level);
  }

  function clearFilters() {
    setPriority("");
    setAction("");
    setType("");
    setEvidence("");
    setAgreement("");
    allPrioritiesButton.current?.focus();
  }

  const counts = report.counts;
  const priorities = [
    { key: "", label: "All", count: report.findings.length },
    { key: "block", label: priorityLabels.block, count: counts.block },
    { key: "should-fix", label: priorityLabels["should-fix"], count: counts.shouldFix },
    { key: "track", label: priorityLabels.track, count: counts.track }
  ];
  const VerdictIcon = report.verdict === "ok" ? CheckCircle2 : CircleAlert;
  return <section className="review-findings-panel" aria-label="Code review report">
    <header className="review-header">
      <div className="review-header-line">
        <h2><ClipboardList size={19} aria-hidden="true" />Code review</h2>
        <span className="review-verdict" data-verdict={report.verdict}>
          <VerdictIcon size={14} aria-hidden="true" />{verdictLabels[report.verdict]}
        </span>
      </div>
      <p className="review-target">{reviewText(report.target)}</p>
    </header>
    <ReportSection label="Review basis">
      <dl className="review-facts">
        <dt>Contract status</dt><dd>{report.contract.status}</dd>
        <dt>Contract source</dt><dd>{reviewText(report.contract.source)}</dd>
        {report.scopeExclusions.length > 0 && <><dt>Out of scope</dt><dd><TextList items={report.scopeExclusions} /></dd></>}
        {report.evidenceUsed.length > 0 && <><dt>Evidence used</dt><dd><TextList items={report.evidenceUsed} /></dd></>}
        <dt>Report format</dt><dd><code>{report.schemaVersion}</code></dd>
      </dl>
    </ReportSection>
    <section className="review-main" aria-label="Review findings">
      <div className="review-findings-header">
        <h3>Findings</h3>
        <span role="status" aria-live="polite">{filtered ? `${findings.length} of ${report.findings.length}` : report.findings.length}</span>
      </div>
      {report.findings.length > 0 && <div className="review-controls">
        <div className="review-priority-filters" role="group" aria-label="Filter by priority">
          {priorities.map(item => <button key={item.key} type="button" aria-pressed={priority === item.key}
            ref={item.key === "" ? allPrioritiesButton : undefined}
            onClick={() => setPriority(item.key)}>{item.label} <span>{item.count}</span></button>)}
        </div>
        <div className="review-selects">
          <FilterSelect label="Action" value={action} onChange={setAction} options={actionLabels} allLabel="All actions" />
          <FilterSelect label="Type" value={type} onChange={setType} options={typeLabels} allLabel="All types" />
          <FilterSelect label="Evidence" value={evidence} onChange={setEvidence} options={evidenceLabels} allLabel="All evidence" />
          {roundtable && <FilterSelect label="Agreement" value={agreement} onChange={setAgreement}
            options={agreementLabels} allLabel="All agreement levels" />}
          <FilterSelect label="Sort by" value={order} onChange={setOrder} options={sortLabels} />
        </div>
        {filtered && <button type="button" className="review-clear" onClick={clearFilters}>Clear filters</button>}
      </div>}
      <RiskOverview findings={findings} />
      {findings.length > 0
        ? <div className="review-finding-list">{findings.map(finding =>
          <FindingDetails key={finding.id} finding={finding} target={report.target} agreement={agreementByFinding.get(finding.id)} />
        )}</div>
        : <p className="review-empty">{filtered ? "No findings match these filters." : "No findings were reported."}</p>}
    </section>
    {([
      ["Owner checks", report.ownerChecks], ["Accepted risks", report.acceptedRisks], ["Notes", report.notes]
    ] as const).map(([label, items]) => items.length > 0 && <ReportSection key={label} label={label} count={items.length}>
      <TextList items={items} />
    </ReportSection>)}
    {counts.dropped > 0 && <ReportSection label="Dropped findings" count={counts.dropped}>
      <ul>{report.dropped.map((item, index) => <li key={index}>
        <strong>{reviewText(item.title)}</strong> · {reviewText(item.reason)}{item.detail && <><br />{reviewText(item.detail)}</>}
      </li>)}</ul>
    </ReportSection>}
  </section>;
}
