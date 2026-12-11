import assert from "node:assert/strict";
import test from "node:test";
import { AUTO_MODEL_ORDER, CURRENT_AGY_TIER_MODELS, CURRENT_CLAUDE_TIER_MODELS, MODEL_GROUP_TIERS, MODEL_OPTIONS, defaultGearProfiles, isAgyModel, isClaudeModel, modelProvider, normalizeModelId, supportsUltraEffort } from "./modelCatalog";
import { AUTO_MODEL_CHOICES } from "./autoModelCatalog";
import { MODEL_OPTIONS as composerModels } from "./client/appConstants";
import { modelOptionLabel, normalizeStoredModel } from "./client/sessionHelpers04";
import { actorModelTier, automaticTaskEffort, crossesModelGroup, modelEfforts, modelLabel, modelPreferredActorReasoningEfforts, modelsByTier, modelTier, modelWorkTier, normalizeModelEffort, recommendedModelsByTier, supportsAutoLowEffort } from "./modelCatalog";
import { gearModelOptionLabel } from "./client/ComposerFrame";
import { roundtableEfforts, parseRoundtableActors, newRoundtableActor } from "./roundtable";
import { normalizeEffortForModel } from "./client/sessionHelpers04";
import { updateGearProfile } from "./client/sessionActions05";

test("Claude gears and actors share provider effort choices and model-switch normalization", () => {
  for (const [family, model] of Object.entries(CURRENT_CLAUDE_TIER_MODELS)) {
    assert.equal(normalizeModelId(family), model);
    assert.ok(composerModels.includes(model));
    assert.equal(modelProvider(family), "claude");
  }
  for (const model of ["opus", "sonnet", "haiku", "fable", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2", "claude-fable-5-1"]) {
    assert.deepEqual(modelEfforts(model), ["low", "medium", "high", "xhigh", "max"]);
    assert.equal(roundtableEfforts(model), modelEfforts(model));
    assert.equal(normalizeModelEffort(model, "minimal"), "low");
    assert.equal(normalizeModelEffort(model, "ultra"), "max");
    assert.equal(normalizeEffortForModel({ AUTO_MODEL_VALUE: "auto" }, "max", model), "max");
    let gears = [{ model: "gpt-6-luna", effort: "ultra" }];
    updateGearProfile({ AUTO_MODEL_VALUE: "auto", modelPreferencesEditRevisionRef: { current: 0 },
      setGearProfiles: (update: (current: typeof gears) => typeof gears) => { gears = update(gears); }
    }, 0, { model });
    assert.equal(gears[0].effort, "max");
    const actors = [newRoundtableActor({ model, effort: "max" }), newRoundtableActor({ model, effort: "minimal" })];
    actors[0].name = "First";
    actors[1].name = "Second";
    assert.equal(parseRoundtableActors(actors)[0].effort, "max");
    assert.equal(actors[1].effort, "low");
    assert.throws(() => parseRoundtableActors([{ ...actors[0], effort: "minimal" }, actors[1]]));
  }
  assert.deepEqual(modelEfforts("gpt-5.4"), ["minimal", "low", "medium", "high", "xhigh"]);
  assert.ok(modelEfforts("gpt-6-luna").includes("ultra"));
  assert.equal(normalizeModelEffort("gpt-5.4", "max"), "xhigh");
});

test("actor effort lists contain supported efforts in increasing order", () => {
  for (const model of MODEL_OPTIONS) {
    let previous = -1;
    for (const effort of modelPreferredActorReasoningEfforts(model)) {
      const index = modelEfforts(model).indexOf(effort);
      assert.ok(index > previous, `${model}: ${effort}`);
      previous = index;
    }
  }
  assert.deepEqual(modelPreferredActorReasoningEfforts("gpt-6.2-sol"), ["medium", "high"]);
  assert.deepEqual(modelPreferredActorReasoningEfforts("opus"), ["high", "xhigh"]);
  assert.deepEqual(modelPreferredActorReasoningEfforts("agy-claude-opus-5-5"), []);
  for (const [kiroModel, claudeModel] of [
    ["kiro-claude-opus-5.5", "claude-opus-5-5"],
    ["kiro-claude-sonnet-5.5", "claude-sonnet-5-5"],
    ["kiro-claude-haiku-5.5", "claude-haiku-5-5"]
  ]) {
    assert.deepEqual(modelPreferredActorReasoningEfforts(kiroModel), modelPreferredActorReasoningEfforts(claudeModel), kiroModel);
    for (const workload of [undefined, "mechanical", "reasoning", "deep_reasoning"] as const) {
      assert.equal(automaticTaskEffort(kiroModel, workload), automaticTaskEffort(claudeModel, workload), `${kiroModel} ${workload}`);
    }
  }
});

test("Fable 5.2 is selectable, survives stored preferences and routes to Claude", () => {
  const model = "claude-fable-5-2";
  assert.ok(composerModels.includes(model));
  assert.equal(modelOptionLabel({}, model), "Fable 5.2");
  assert.equal(normalizeModelId(model), model);
  assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, model), model);
  assert.equal(modelProvider(model), "claude");
  assert.equal(isClaudeModel(model), true);
  assert.ok(!(AUTO_MODEL_ORDER as readonly string[]).includes(model));
  assert.equal(supportsUltraEffort(model), false);
  assert.equal(modelWorkTier(model), "astra");
});

test("legacy Fable 5.1 keeps its id, label, tier and stored selection", () => {
  const legacy = "claude-fable-5-1";
  assert.equal(normalizeModelId(legacy), legacy, "5.1 must not be rewritten to 5.2");
  assert.equal(modelLabel(legacy), "Fable 5.1");
  assert.equal(modelWorkTier(legacy), "astra");
  assert.equal(modelProvider(legacy), "claude");
  assert.ok(composerModels.includes(legacy), "stored 5.1 selections must stay valid");
  assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, legacy), legacy);
  assert.deepEqual(modelEfforts(legacy), modelEfforts("claude-fable-5-2"));
  assert.notEqual(normalizeModelId("fable"), legacy);
});

test("composer, persisted gears and Auto share the catalog", () => {
  assert.equal(composerModels, MODEL_OPTIONS);
  assert.deepEqual(Object.keys(AUTO_MODEL_CHOICES), AUTO_MODEL_ORDER);
  for (const model of AUTO_MODEL_ORDER) {
    assert.ok(composerModels.includes(model));
    assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, model), model);
    assert.match(modelOptionLabel({}, model), /^6(?:\.\d+)? (Luna|Sol|Astra)$/);
    assert.equal(supportsUltraEffort(model), true);
  }
  const first = defaultGearProfiles();
  first[0].model = "changed" as typeof first[0]["model"];
  assert.notEqual(defaultGearProfiles()[0].model, "changed");
  assert.ok(defaultGearProfiles().every(gear => composerModels.includes(gear.model)));
  assert.equal(normalizeModelId("gpt-5.6-terra"), "gpt-6-luna");
  assert.equal(normalizeModelId("gpt-5.6-sol"), "gpt-6-sol");
  assert.ok(MODEL_OPTIONS.includes("gpt-6.1-terra"));
  assert.equal(normalizeModelId("gpt-6.1-terra"), "gpt-6.1-terra");
  assert.equal(modelLabel("gpt-6.1-terra"), "6.1 Terra");
  assert.equal(modelWorkTier("gpt-6.1-terra"), null, "Sonnet-class Terra is outside the Sol/Opus tier");
  assert.equal(modelWorkTier("gpt-6.1-sol"), "sol");
});

test("6.2 models are selectable and preserve tier/effort metadata without migrating older selections", () => {
  for (const [current, previous, tier, label] of [
    ["gpt-6.2-sol", "gpt-6.1-sol", "sol", "6.2 Sol"],
    ["gpt-6.2-astra", "gpt-6-astra", "astra", "6.2 Astra"]
  ]) {
    assert.ok(composerModels.includes(current));
    assert.equal(modelLabel(current), label);
    assert.equal(modelProvider(current), "codex");
    assert.equal(modelWorkTier(current), tier);
    assert.deepEqual(modelEfforts(current), modelEfforts(previous));
    assert.equal(supportsAutoLowEffort(current), supportsAutoLowEffort(previous));
    for (const model of [current, previous]) {
      assert.equal(normalizeModelId(model), model);
      assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, model), model);
    }
  }
  assert.equal(modelLabel("gpt-6.1-sol"), "6.1 Sol");
  assert.equal(modelLabel("gpt-6-astra"), "6 Astra");
  assert.deepEqual(AUTO_MODEL_ORDER, [MODEL_GROUP_TIERS.codex.l, MODEL_GROUP_TIERS.codex.hi, MODEL_GROUP_TIERS.codex.xhi]);
});

test("crossesModelGroup flags cross-provider switches across Codex, Claude Code, and Antigravity", async () => {
  assert.equal(crossesModelGroup("claude-opus-5-5", "gpt-6-sol"), true);
  assert.equal(crossesModelGroup("gpt-6-sol", "claude-sonnet-5-5"), true);
  assert.equal(crossesModelGroup("gpt-6-sol", "gemini-4-neon"), true);
  assert.equal(crossesModelGroup("claude-opus-5-5", "gemini-4-neon"), true);
  assert.equal(crossesModelGroup("gemini-4-neon", "gemini-3.8-flash"), false);
  assert.equal(crossesModelGroup("claude-opus-5-5", "claude-haiku-5-5"), false);
  assert.equal(crossesModelGroup("gpt-6-sol", "gpt-5.4"), false);
  assert.equal(crossesModelGroup(undefined, "gpt-6-sol"), false);
});

test("Antigravity (agy) models are selectable, normalized, and have provider efforts", () => {
  for (const model of Object.values(CURRENT_AGY_TIER_MODELS)) {
    assert.ok(composerModels.includes(model));
    assert.equal(modelProvider(model), "agy");
    assert.equal(isAgyModel(model), true);
    assert.equal(isClaudeModel(model), false);
    assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, model), model);
  }
  assert.equal(normalizeModelId("gemini-4-neon-xhigh"), "gemini-4-neon");
  assert.equal(normalizeModelId("gemini-4-carbon"), "gemini-4-carbon");
  assert.equal(normalizeModelId("gemini-4-carbon-high"), "gemini-4-carbon");
  assert.ok(composerModels.includes("gemini-4-carbon"));
  assert.ok(composerModels.includes("gemini-pro-orchestrator"));
  assert.equal(modelLabel("gemini-4-carbon"), "Gemini 4 Carbon");
  assert.equal(modelLabel("gemini-pro-orchestrator"), "AGY Orchestrator (Carbon)");
  assert.equal(modelWorkTier("gemini-4-carbon"), "astra");
  assert.equal(actorModelTier("gemini-4-carbon"), "agy-neon");
  assert.equal(actorModelTier("gemini-pro-orchestrator"), "agy-neon");
  assert.equal(normalizeModelId("gemini-3.8-flash-low"), "gemini-3.8-flash");
  assert.deepEqual(modelEfforts("gemini-4-neon"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(modelEfforts("gemini-4-hydrogen"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(modelEfforts("gemini-4-carbon"), ["low", "medium", "high"]);
  assert.deepEqual(modelEfforts("gemini-4-argon"), ["low", "medium", "high"]);
  assert.deepEqual(modelEfforts("gemini-3.8-flash"), ["low", "medium", "high"]);
  assert.equal(normalizeModelEffort("gemini-4-neon", "ultra"), "xhigh");
  assert.equal(normalizeModelEffort("gemini-3.8-flash", "max"), "high");
  assert.equal(normalizeModelEffort("gemini-3.8-flash", "minimal"), "low");
});

test("Carbon uses the shared highest work tier used by Astra and Fable", () => {
  assert.equal(CURRENT_AGY_TIER_MODELS.carbon, "gemini-4-carbon");
  assert.deepEqual(modelsByTier(["gemini-4-carbon", "gemini-4-argon", "gpt-6-astra", "gemini-4-neon", "gemini-4-hydrogen"]),
    [["gemini-4-hydrogen"], [], ["gemini-4-neon"], ["gemini-4-carbon", "gemini-4-argon", "gpt-6-astra"]]);
  const highestWorkTier = modelWorkTier("gpt-6-astra");
  assert.equal(highestWorkTier, "astra");
  for (const model of ["gemini-4-carbon", "claude-fable-5-2"]) {
    assert.ok(composerModels.includes(model), `${model} remains in the model list`);
    assert.equal(modelWorkTier(model), highestWorkTier);
  }
});

test("all routing groups expose the same workload slots and shared models appear only once", () => {
  for (const [group, lineup] of Object.entries(MODEL_GROUP_TIERS)) {
    const { l, m, hi, xhi } = lineup;
    for (const [tier, model] of Object.entries(lineup)) {
      if (model === null) continue;
      assert.ok(MODEL_OPTIONS.includes(model), `${group} ${tier}`);
      assert.equal(modelTier(model), tier === "m" && model === hi ? "hi" : tier, `${group} ${tier}`);
    }
    assert.deepEqual(recommendedModelsByTier(group as keyof typeof MODEL_GROUP_TIERS).flat(),
      [...new Set([l, m, hi, xhi].filter(model => model !== null))]);
  }
});

test("Opus and Sonnet 5.5 are selectable on both Claude Code and Antigravity as distinct models", () => {
  const pairs = [["claude-opus-5-5", "agy-claude-opus-5-5"], ["claude-sonnet-5-5", "agy-claude-sonnet-5-5"]] as const;
  for (const [claudeCodeModel, agyModel] of pairs) {
    assert.ok(composerModels.includes(claudeCodeModel));
    assert.ok(composerModels.includes(agyModel));
    assert.equal(modelProvider(claudeCodeModel), "claude");
    assert.equal(modelProvider(agyModel), "agy");
    assert.equal(crossesModelGroup(claudeCodeModel, agyModel), true);
    assert.equal(normalizeStoredModel({ AUTO_MODEL_VALUE: "auto", MODEL_OPTIONS }, agyModel), agyModel);
    assert.deepEqual(modelEfforts(agyModel), ["low", "medium", "high"]);
    assert.equal(normalizeModelEffort(agyModel, "max"), "high");
    assert.notEqual(modelLabel(agyModel), modelLabel(claudeCodeModel));
  }
  assert.equal(modelLabel("agy-claude-opus-5-5"), "Opus 5.5 (AGY)");
  assert.equal(modelWorkTier("agy-claude-opus-5-5"), "sol");
  assert.equal(modelWorkTier("agy-claude-sonnet-5-5"), null);
  assert.equal(actorModelTier("agy-claude-opus-5-5"), "agy-opus");
  assert.equal(actorModelTier("agy-claude-sonnet-5-5"), "agy-sonnet");
  assert.equal(actorModelTier("claude-opus-5-5"), "claude-opus");
});

test("gear box tags Claude Code models so CC and AGY Opus/Sonnet stay distinguishable", () => {
  assert.equal(gearModelOptionLabel("claude-opus-5-5", modelLabel("claude-opus-5-5")), "Opus 5.5 (CC)");
  assert.equal(gearModelOptionLabel("agy-claude-opus-5-5", modelLabel("agy-claude-opus-5-5")), "Opus 5.5 (AGY)");
  assert.equal(gearModelOptionLabel("gemini-4-neon", modelLabel("gemini-4-neon")), "Gemini 4 Neon");
});
