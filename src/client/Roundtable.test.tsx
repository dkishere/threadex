import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { registerHooks } from "node:module";
import { roundtableConclusionPreview, withRoundtableConclusion, type RoundtableRound } from "../roundtable";
import { readFileSync } from "node:fs";

// The component imports stylesheets, which Node cannot load; stub them for server rendering only.
registerHooks({ load: (url, context, nextLoad) => url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context) });
const { RoundtableTurn } = await import("./Roundtable");
const { MarkdownContent, MarkdownWorkspaceContext } = await import("./MarkdownContent");

const names = ["Robin", "Willow"];
const hostReply = {
  taskType: "research", template: "summary", overview: "Both actors support a schedule first.",
  sections: [
    { title: "Proposals", items: [{ title: "Ship explicit schedules first", text: "Users pre-authorise the run.", actors: names }] },
    { title: "Open questions", kind: "questions", items: [{ title: "Is waking per actor or per project?", text: "", actors: ["Willow"] }] }
  ]
};
const round = (summary: string, overrides: Partial<RoundtableRound> = {}) => ({
  turnId: "rt_1", sessionId: "tx_1", revision: 3, prompt: "Topic", created: "", status: "done", context: null, summarizerModel: "", hostModel: "", hostEffort: "",
  answers: names.map(name => ({ actor: { id: name, name, model: "gpt-5.5", effort: "high", systemPrompt: "" }, status: "done", text: "", error: null })),
  summary, synthesis: null, error: null, tokenIn: 0, tokenOut: 0, ...overrides
}) as RoundtableRound;
const render = (value: RoundtableRound) => renderToStaticMarkup(<RoundtableTurn round={value} onRetry={() => {}} />);

test("review conclusions show a readable preview and report even when host positions are invalid", () => {
  const report = JSON.parse(readFileSync(new URL("../../skills/threadex-code-review/example.json", import.meta.url), "utf8"));
  const summary = "```json\n" + JSON.stringify({ taskType: "code_review", template: "review", report, issues: [] }) + "\n```";
  const value = withRoundtableConclusion(round(summary));
  assert.equal(value.synthesis, null);
  assert.match(roundtableConclusionPreview(value), /^Code review · changes requested · 1 finding/);
  const html = render(value);
  assert.match(html, /aria-label="Round table review"/);
  assert.ok(html.includes(report.findings[0].title));
  assert.doesNotMatch(html, /language-json|schemaVersion|taskType/);
});

test("unreadable review conclusions show a neutral message while plain text remains unchanged", () => {
  const unreadable = round('```json\n{"taskType":"code_review","template":"review","report":');
  assert.equal(roundtableConclusionPreview(unreadable), "Code review report could not be displayed.");
  const html = render(unreadable);
  assert.match(html, /Code review report could not be displayed/);
  assert.doesNotMatch(html, /taskType|language-json/);
  const plain = round("Both actors agree on a schedule.");
  assert.equal(roundtableConclusionPreview(plain), plain.summary);
  assert.doesNotMatch(render(plain), /Code review report could not be displayed/);
});

test("a stored fenced host reply renders as the structured conclusion card", () => {
  const html = render(withRoundtableConclusion(round("```json\n" + JSON.stringify(hostReply) + "\n```")));
  assert.match(html, /aria-label="Round table synthesis"/);
  assert.match(html, /data-template="summary"/);
  assert.match(html, /Research · Summary/);
  assert.match(html, /Both actors support a schedule first\./);
  assert.match(html, /1 question/);
  assert.doesNotMatch(html, /language-json|taskType|could not be formatted/);
});

test("a titled item with text expands and a question that has no text is a plain row", () => {
  const html = render(withRoundtableConclusion(round(JSON.stringify(hostReply))));
  assert.equal(html.match(/<details class="roundtable-summary-detail"/g)?.length, 1, "only the item with text can expand");
  assert.match(html, /<div class="roundtable-summary-static">[\s\S]*Is waking per actor or per project\?/);
  assert.match(html, /Expand all/);
  const questionsOnly = { ...hostReply, sections: [hostReply.sections[1]] };
  assert.doesNotMatch(render(withRoundtableConclusion(round(JSON.stringify(questionsOnly)))), /Expand all/, "nothing to expand, so no toggle");
});

test("an unreadable host reply keeps the progress card and says its raw response is shown", () => {
  for (const summary of ["```json\n{\"taskType\":\"research\",\"template\":\"summary\",\"overview\":\"cut off", "{\"template\":\"summary\"}",
    "```json\n" + JSON.stringify({ ...hostReply, sections: [{ title: "A", items: [{ title: "Q?", actors: ["Ghost"] }] }] }) + "\n```"]) {
    const html = render(withRoundtableConclusion(round(summary)));
    assert.match(html, /aria-label="Round table progress"/);
    assert.match(html, /role="status">The host&#x27;s conclusion could not be formatted, so its raw response is shown below\./);
    assert.doesNotMatch(html, /Round table synthesis/);
  }
  // Older rounds concluded in plain prose, and a running or empty round has no reply to explain.
  for (const value of [round("Both actors agree on a schedule."), round("", { status: "host" }), round("")]) {
    const html = render(withRoundtableConclusion(value));
    assert.match(html, /aria-label="Round table progress"/);
    assert.doesNotMatch(html, /could not be formatted/);
  }
});

test("ordinary JSON code blocks and visualize previews in MarkdownContent remain unaffected", () => {
  const ordinaryJson = '```json\n{"name":"threadex","taskType":"research","count":2}\n```';
  const jsonHtml = renderToStaticMarkup(<MarkdownContent>{ordinaryJson}</MarkdownContent>);
  assert.match(jsonHtml, /<code class="language-json">/);
  assert.doesNotMatch(jsonHtml, /Round table synthesis/);

  const visualize = 'visualize{"path":"/project/output/summary.html","title":"Summary view"}';
  const vizHtml = renderToStaticMarkup(
    <MarkdownWorkspaceContext.Provider value={{ workspaceId: "threadex", sessionId: "tx_viz" }}>
      <MarkdownContent>{visualize}</MarkdownContent>
    </MarkdownWorkspaceContext.Provider>
  );
  assert.match(vizHtml, /<iframe[^>]*title="Summary view"/);
  assert.doesNotMatch(vizHtml, /visualize/);
});
