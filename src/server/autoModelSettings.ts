import { AUTO_MODEL_ORDER, supportsAutoLowEffort } from "../modelCatalog";
import { Router } from "express";
import { mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { isAutoEffort, normalizeAutoModel, type AutoCustomRules, type AutoModel } from "../autoModelCatalog";
import { DECISION_BACKENDS, DEFAULT_DECISION_POLICIES, normalizeStoredDecisionPolicies, validDecisionPolicies, type ConfiguredDecisionBackend, type DecisionPolicies } from "../decisionSettings";

function storedAutoRule<T>(rules: Record<string, T>, model: AutoModel): T | undefined {
  return rules[model] ?? Object.entries(rules).find(([savedModel]) => normalizeAutoModel(savedModel) === model)?.[1];
}

/** Global server credential, never returned to clients or included in turn metadata. */
export class AutoModelSettings {
  constructor(private readonly path: string) {}

  private customRulesPath(): string {
    return `${this.path}.custom-rules.json`;
  }

  apiKey(): string | undefined {
    try {
      // An explicitly cleared setting overrides an environment-provided default.
      return readFileSync(this.path, "utf8").trim() || undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Unable to read Auto model settings.");
      return process.env.TYPESAFE_API_KEY?.trim() || undefined;
    }
  }

  status() {
    return {
      apiKeyConfigured: Boolean(this.apiKey()),
      selectorModel: "jev-latest",
      backends: Object.fromEntries(DECISION_BACKENDS.map(id => [id, { apiKeyConfigured: Boolean(this.backendKey(id)), ...(id === "llm" ? { execution: "cli" } : {}) }])),
      policies: this.policies(),
      ...this.customRules()
    };
  }

  backendKey(id: ConfiguredDecisionBackend): string | undefined {
    // LLM simulation uses Codex/Claude login; legacy .llm keys are never loaded.
    if (id === "llm") return undefined;
    if (id === "jev") return this.apiKey();
    try { return readFileSync(`${this.path}.${id}`, "utf8").trim() || undefined; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Unable to read Decision settings.");
      if (id === "google") return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || undefined;
      if (id === "openai") return process.env.OPENAI_API_KEY?.trim() || undefined;
      return undefined;
    }
  }

  saveBackendKey(id: ConfiguredDecisionBackend, key: string) {
    if (id === "llm") throw new Error("LLM simulation uses Codex/Claude helper login, not an API key.");
    this.writePrivateSetting(id === "jev" ? this.path : `${this.path}.${id}`, key.trim());
    return this.status();
  }

  policies(): DecisionPolicies {
    try {
      const value: unknown = JSON.parse(readFileSync(`${this.path}.decision-policies.json`, "utf8"));
      const normalized = normalizeStoredDecisionPolicies(value);
      if (!normalized) throw new Error("Invalid Decision settings.");
      return normalized;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Unable to read Decision settings.");
      return structuredClone(DEFAULT_DECISION_POLICIES);
    }
  }

  savePolicies(policies: DecisionPolicies) {
    if (!validDecisionPolicies(policies)) throw new Error("Invalid Decision policies.");
    this.writePrivateSetting(`${this.path}.decision-policies.json`, JSON.stringify(policies));
    return this.status();
  }

  save(apiKey: string) {
    this.writePrivateSetting(this.path, apiKey.trim());
    return this.status();
  }

  customRules(): { customRulesEnabled: boolean; customRules: AutoCustomRules } {
    try {
      const parsed = JSON.parse(readFileSync(this.customRulesPath(), "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { customRulesEnabled: false, customRules: {} };
      const source = parsed as Record<string, unknown>;
      const savedRules = source.customRules;
      const customRules: AutoCustomRules = {};
      if (!savedRules || typeof savedRules !== "object" || Array.isArray(savedRules)) {
        return { customRulesEnabled: false, customRules };
      }
      for (const model of AUTO_MODEL_ORDER) {
        const rule = storedAutoRule(savedRules as Record<string, unknown>, model);
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;
        const record = rule as Record<string, unknown>;
        const efforts = Array.isArray(record.efforts) ? record.efforts.filter(isAutoEffort) : isAutoEffort(record.effort) ? [record.effort] : [];
        const allowed = [...new Set(efforts)].filter(effort => supportsAutoLowEffort(model) || !["low", "medium"].includes(effort));
        if (typeof record.enabled !== "boolean" || typeof record.condition !== "string") continue;
        customRules[model] = { enabled: record.enabled, efforts: allowed.length ? allowed : ["high"], condition: record.condition.trim() };
      }
      return { customRulesEnabled: source.customRulesEnabled === true, customRules };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw new Error("Unable to read Auto model settings.");
      return { customRulesEnabled: false, customRules: {} };
    }
  }

  saveCustomRules(customRulesEnabled: boolean, rules: AutoCustomRules) {
    const customRules: AutoCustomRules = {};
    for (const model of AUTO_MODEL_ORDER) {
      const rule = storedAutoRule(rules, model);
      if (rule) customRules[model] = { ...rule, condition: rule.condition.trim() };
    }
    this.writePrivateSetting(this.customRulesPath(), JSON.stringify({ customRulesEnabled, customRules }, null, 2));
    return this.status();
  }

  private writePrivateSetting(path: string, value: string) {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, value, { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}

export function createAutoModelSettingsRouter(settings: AutoModelSettings) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
  router.get("/", (_req, res) => {
    try { res.json(settings.status()); }
    catch { res.status(500).json({ error: "Unable to read Auto model settings." }); }
  });
  router.put("/", (req, res) => {
    if (Object.hasOwn(req.body ?? {}, "policies") || Object.hasOwn(req.body ?? {}, "backend")) {
      const { policies, backend, apiKey } = req.body;
      if (backend === "llm") {
        res.status(400).json({ error: "LLM simulation uses Codex/Claude helper login and the helper model settings; no API key is needed." });
        return;
      }
      if (policies !== undefined && !validDecisionPolicies(policies)
        || backend !== undefined && (!DECISION_BACKENDS.includes(backend) || typeof apiKey !== "string" || apiKey.length > 512 || /\s/.test(apiKey.trim()))) {
        res.status(400).json({ error: "Provide a valid backend key and purpose policies (unique backend order and thresholds from 0 to 1)." });
        return;
      }
      try {
        if (backend !== undefined) settings.saveBackendKey(backend, apiKey);
        if (policies !== undefined) settings.savePolicies(policies);
        res.json(settings.status());
      } catch { res.status(500).json({ error: "Unable to save Decision settings." }); }
      return;
    }
    const hasApiKey = Object.hasOwn(req.body ?? {}, "apiKey");
    const hasCustomRules = Object.hasOwn(req.body ?? {}, "customRulesEnabled") || Object.hasOwn(req.body ?? {}, "customRules");
    const apiKey = req.body?.apiKey;
    const customRulesEnabled = req.body?.customRulesEnabled;
    const customRules = req.body?.customRules;
    if (!hasApiKey && !hasCustomRules) {
      res.status(400).json({ error: "Provide an API key or custom rules." });
      return;
    }
    if (hasApiKey && (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 512 || /\s/.test(apiKey.trim()))) {
      res.status(400).json({ error: "Enter a valid TypeSafe API key." });
      return;
    }
    if (hasCustomRules) {
      if (typeof customRulesEnabled !== "boolean" || !customRules || typeof customRules !== "object" || Array.isArray(customRules)) {
        res.status(400).json({ error: "Custom rules must include an enabled flag and rule object." });
        return;
      }
      const entries = Object.entries(customRules as Record<string, unknown>);
      const modelTiers = new Set<AutoModel>();
      const invalid = entries.some(([requestedModel, value]) => {
        const model = normalizeAutoModel(requestedModel);
        if (!model || modelTiers.has(model) || !value || typeof value !== "object" || Array.isArray(value)) return true;
        modelTiers.add(model);
        const rule = value as Record<string, unknown>;
        return typeof rule.enabled !== "boolean" || !Array.isArray(rule.efforts) || !rule.efforts.length
          || rule.efforts.some(effort => !isAutoEffort(effort) || (!supportsAutoLowEffort(model) && ["low", "medium"].includes(effort)))
          || typeof rule.condition !== "string" || rule.condition.length > 10_000;
      });
      const totalChars = entries.reduce((total, [, value]) => total + String((value as Record<string, unknown>)?.condition ?? "").length, 0);
      const enabledCount = entries.filter(([, value]) => (value as Record<string, unknown>)?.enabled === true).length;
      if (invalid || totalChars > 20_000 || (customRulesEnabled && enabledCount === 0)) {
        res.status(400).json({ error: "Use valid model rules, enable at least one model, and keep conditions within 20,000 characters total." });
        return;
      }
    }
    try {
      if (hasApiKey) settings.save(apiKey);
      if (hasCustomRules) settings.saveCustomRules(customRulesEnabled, customRules as AutoCustomRules);
      res.json(settings.status());
    }
    catch { res.status(500).json({ error: "Unable to save Auto model settings." }); }
  });
  router.delete("/", (_req, res) => {
    try { res.json(settings.save("")); }
    catch { res.status(500).json({ error: "Unable to clear Auto model settings." }); }
  });
  return router;
}
