import assert from "node:assert/strict";
import test from "node:test";
import { manualKiroLoginCommand, parseKiroLoginOutput, parseKiroUsageOutput, parseKiroWhoami } from "./kiroAccounts";
import { kiroCreditsExhausted } from "./kiroAccountStore";

const USAGE_REPORT = [
  "Estimated Usage | resets on 2027-01-01 | KIRO PRO",
  "Bonus credits",
  "Kiro re:Invent bonus credits: 0.00/10000 credits used, expires in 51 days",
  "Trial credits: 0.00/500 credits used, expires in 354 days",
  "Credits (73.58 of 984 covered in plan), 7.5%",
  "Additional credits:",
  "  Add-on credits available for purchase",
  "Manage your plan or purchase add-on credits at https://app.kiro.dev/account/usage"
].join("\n");

test("parseKiroUsageOutput reads the plan, reset date, plan credits and bonus grants", () => {
  const now = Date.parse("2026-12-11T00:00:00Z");
  const snapshot = parseKiroUsageOutput(USAGE_REPORT, now);
  assert.equal(snapshot.planName, "KIRO PRO");
  assert.equal(snapshot.resetsAt, Date.parse("2027-01-01T00:00:00Z"));
  assert.deepEqual(snapshot.credits, { used: 73.58, limit: 984, usedPercent: 7.5 });
  assert.deepEqual(snapshot.bonuses, [
    { name: "Kiro re:Invent bonus credits", used: 0, limit: 10000, expiresAt: now + 51 * 86_400_000 },
    { name: "Trial credits", used: 0, limit: 500, expiresAt: now + 354 * 86_400_000 }
  ]);
  assert.equal(kiroCreditsExhausted(snapshot, now), false);
  assert.equal(kiroCreditsExhausted({ credits: { used: 984, limit: 984, usedPercent: 100 } }), true);
  assert.equal(kiroCreditsExhausted({ credits: { used: 984, limit: 984, usedPercent: 100 }, bonuses: [{ name: "Trial credits", used: 1, limit: 500, expiresAt: null }] }), false);
  assert.equal(kiroCreditsExhausted({}), null);
  assert.equal(parseKiroUsageOutput("Not logged in").credits, undefined);
});

test("parseKiroWhoami reads the JSON login and treats other output as logged out", () => {
  assert.deepEqual(parseKiroWhoami('{"accountType":"SocialGoogle","provider":"Google","email":"me@example.com"}\n'), {
    loggedIn: true, authMethod: "Google", email: "me@example.com", error: null
  });
  assert.deepEqual(parseKiroWhoami('{"accountType":"BuilderId"}'), { loggedIn: true, authMethod: "BuilderId", email: null, error: null });
  assert.deepEqual(parseKiroWhoami("Not logged in\n"), { loggedIn: false, authMethod: null, email: null, error: "Not logged in." });
});

test("parseKiroLoginOutput finds the device URL and user code", () => {
  const output = "\nConfirm the following code in the browser\nCode: NBZV-HXGJ\n\nOpen this URL: https://view.awsapps.com/start/#/device?user_code=NBZV-HXGJ\n\u001b[?25l▰▱▱ Logging in...";
  assert.deepEqual(parseKiroLoginOutput(output), {
    loginUrl: "https://view.awsapps.com/start/#/device?user_code=NBZV-HXGJ",
    userCode: "NBZV-HXGJ"
  });
  assert.deepEqual(parseKiroLoginOutput("starting"), { loginUrl: null, userCode: null });
});

test("manualKiroLoginCommand isolates HOME for account directories", () => {
  assert.match(manualKiroLoginCommand(""), /kiro-cli login --use-device-flow$/);
  assert.match(manualKiroLoginCommand("/tmp/it's"), /^HOME='\/tmp\/it'\\''s' .*kiro-cli login --use-device-flow$/);
});
