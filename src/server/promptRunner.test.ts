import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { CONTEXT_FORK_USER_SUFFIX } from "../contextFork";
import { AUTO_MODEL_ORDER } from "../modelCatalog";
import { resolveManagedModePrompt } from "../managedMode";
import { WORKSPACE_MANAGER_ROUTING_INSTRUCTIONS } from "./workspaceManagerRouting";
import { WORKSPACE_MANAGER_INSTRUCTIONS, workspaceManagerContext } from "./workspaceManager";
import { MANAGER_REPLY_LANGUAGE_INSTRUCTIONS } from "./replyLanguage";
import { AGY_PROGRESS_INSTRUCTIONS } from "./agyRunner";
import { KIRO_PROGRESS_INSTRUCTIONS } from "./kiroRunner";
import {
  CONTINUE_TODO_PLAN_USER_SUFFIX,
  FORCE_TODO_PLAN_DEVELOPER_INSTRUCTIONS,
  FORCE_TODO_PLAN_USER_SUFFIX
} from "./todoInstructions";

const projectRoot = resolve(import.meta.dirname, "../..");
const runnerPath = resolve(import.meta.dirname, "promptRunner.ts");

test("native Codex delivers Threadex turn and steer instructions to the model", async (t) => {
  const executable = process.env.CODEX_PATH || "codex";
  if (spawnSync(executable, ["--version"]).error?.message.includes("ENOENT")) {
    t.skip("Codex CLI is unavailable");
    return;
  }
  const root = mkdtempSync(resolve(tmpdir(), "threadex-native-context-"));
  const jobPath = resolve(root, "job.json");
  const controlPath = resolve(root, "control.ndjson");
  const controlResultDir = resolve(root, "acks");
  mkdirSync(controlResultDir);
  const logPath = resolve(root, "runner.ndjson");
  const modelInputs: string[] = [];
  let releaseFirstRequest!: () => void;
  const steerAccepted = new Promise<void>(resolve => { releaseFirstRequest = resolve; });
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    modelInputs.push(JSON.stringify(JSON.parse(body).input));
    if (modelInputs.length === 1) await steerAccepted;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end('data: {"type":"response.created","response":{"id":"resp_local"}}\n\n' +
      'data: {"type":"response.completed","response":{"id":"resp_local","status":"completed","output":[]}}\n\n');
  });
  await new Promise<void>(ready => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  writeFileSync(resolve(root, "config.toml"), [
    'model_provider = "localtest"', '[model_providers.localtest]', 'name = "Local test"',
    `base_url = "http://127.0.0.1:${address.port}/v1"`, 'wire_api = "responses"'
  ].join("\n"));
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-native", turnId: "turn-native", cwd: root, codexHome: root,
    model: "gpt-6.2-astra", message: "start-user-marker", developerInstructions: "start-application-marker",
    logPath, controlPath, controlResultDir
  }));
  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot, stdio: "ignore",
    env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: root, CODEX_PATH: executable, CODEX_SANDBOX_MODE: "read-only" }
  });
  const exited = new Promise<number | null>(done => child.once("exit", done));
  t.after(async () => {
    releaseFirstRequest();
    if (child.exitCode === null) child.kill();
    await exited;
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    rmSync(root, { recursive: true, force: true });
  });
  await waitFor(() => modelInputs.length > 0, 15_000);
  assert.match(modelInputs[0], /start-user-marker/);
  assert.match(modelInputs[0], /one full JSON object with schemaVersion threadex-review\.v1 inside a single json fenced block/);
  assert.match(modelInputs[0], /start-application-marker/);
  appendFileSync(controlPath, JSON.stringify({
    id: "native-steer", source: "user", message: "steer-user-marker", developerInstructions: "steer-application-marker"
  }) + "\n");
  const acknowledgement = resolve(controlResultDir, "native-steer.json");
  await waitFor(() => existsSync(acknowledgement));
  assert.equal(JSON.parse(readFileSync(acknowledgement, "utf8")).ok, true);
  releaseFirstRequest();
  await waitFor(() => modelInputs.length >= 2, 10_000);
  assert.match(modelInputs[1], /steer-user-marker/);
  assert.match(modelInputs[1], /steer-application-marker/);
  await waitFor(() => child.exitCode !== null, 10_000);
  assert.equal(await exited, 0);
});

test("prompt runner serializes burst callbacks so terminal updates are not stranded", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-callback-burst-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const pendingLogPath = resolve(root, "pending.ndjson");
  const appServerExitMarkerPath = resolve(root, "app-server-exited");
  const turnParamsPath = resolve(root, "turn-params.json");
  const nativeSessionsPath = resolve(root, "codex-home", "sessions");
  mkdirSync(nativeSessionsPath, { recursive: true });
  const nativeLogPath = resolve(nativeSessionsPath, "rollout-thread-1.jsonl");
  const usageEntry = (timestamp: string, total: number) => JSON.stringify({
    timestamp, type: "event_msg", payload: { type: "token_count", info: { total } }
  }) + "\n";
  writeFileSync(nativeLogPath, usageEntry(new Date().toISOString(), 10));
  const receivedEvents: string[] = [];
  let persistedTokenSamples: Array<{ info: { total: number } }> = [];
  let turnCompletedCallbackIndex = -1;
  let appServerExitedBeforeResult = false;
  let authSyncStartedAfterCompletion = false;
  let callbackQueue = Promise.resolve();

  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.method !== "POST" || !body) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({}));
      return;
    }
    const update = JSON.parse(body);
    if (request.url === "/api/runner/account-auth-sync") {
      authSyncStartedAfterCompletion = receivedEvents.includes("result") && receivedEvents.includes("done");
      // A following prompt can append to the same thread during cleanup.
      appendFileSync(nativeLogPath, usageEntry(new Date(Date.now() + 1_000).toISOString(), 20));
      // Simulate slow bookkeeping. Completion must already have reached the
      // manager, allowing it to schedule the next prompt while this waits.
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    const current = callbackQueue.then(async () => {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
      if (update.event === "codex" && update.data?.method === "turn/completed") {
        turnCompletedCallbackIndex = receivedEvents.length;
      }
      if (update.event === "result") {
        appServerExitedBeforeResult = existsSync(appServerExitMarkerPath);
      }
      if (update.event === "token_count") {
        persistedTokenSamples = update.data.samples;
        assert.equal(update.data.threadId, undefined, "late usage must not rebind the session thread");
      }
      receivedEvents.push(update.event);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
    callbackQueue = current.catch(() => undefined);
    await current;
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const close = () => {
  writeFileSync(process.env.APP_SERVER_EXIT_MARKER_PATH, "exited");
  process.exit(0);
};
process.on("SIGTERM", close);
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.APP_SERVER_TURN_PARAMS_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    for (let index = 0; index < 50; index += 1) {
      send({ method: "item/agentMessage/delta", params: { itemId: "answer-1", delta: "x" } });
    }
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "complete" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
}).on("close", close);
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "test callback burst",
    managedMode: true,
    accountId: "account-1",
    accountAuthVersion: 1,
    fastMode: true,
    serverUrl: `http://127.0.0.1:${address.port}`,
    logPath,
    pendingLogPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      APP_SERVER_EXIT_MARKER_PATH: appServerExitMarkerPath,
      APP_SERVER_TURN_PARAMS_PATH: turnParamsPath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));

  assert.equal(exitCode, 0, stderr);
  assert.equal(JSON.parse(readFileSync(turnParamsPath, "utf8")).serviceTierForTurn, "fast");
  assert.match(JSON.parse(readFileSync(turnParamsPath, "utf8")).input[0].text, /\[Managed mode\]/);
  assert.match(JSON.parse(readFileSync(turnParamsPath, "utf8")).additionalContext.threadexTurn.value, /Current Threadex Managed mode: ON/);
  assert.equal(JSON.parse(readFileSync(jobPath, "utf8")).message, "test callback burst");
  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.some((entry) => entry.event === "runner.callback_error"), false);
  assert.equal(existsSync(pendingLogPath), false);
  assert.ok(receivedEvents.includes("result"));
  assert.ok(turnCompletedCallbackIndex >= 0);
  assert.ok(turnCompletedCallbackIndex < receivedEvents.indexOf("result"));
  assert.equal(appServerExitedBeforeResult, true);
  assert.equal(authSyncStartedAfterCompletion, true);
  assert.ok(receivedEvents.indexOf("done") < receivedEvents.indexOf("token_count"));
  assert.deepEqual(persistedTokenSamples.map((sample) => sample.info.total), [10]);
});

test("prompt runner uses attached source metadata before Browser Bridge", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-browser-context-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const contextPath = resolve(root, "browser-bridge-context.json");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(contextPath, JSON.stringify({
    kind: "browser-bridge-context",
    tabId: 42,
    url: "http://localhost:8082/assessment",
    selector: "button[aria-label='Set human attention score to 3']",
    "react-components": [{ name: "AttentionScoreControl", sourceRef: 0 }],
    "react-source-locations": [{
      fileName: "/workspace/src/AttentionScoreControl.tsx",
      lineNumber: 27,
      columnNumber: 9
    }],
    "extension-context-key": "codex-browser-bridge:context:42:test"
  }), "utf8");
  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "Refine the selected score indicator",
    attachments: [{
      id: "browser-context-1",
      name: "browser-bridge-context-42.json",
      mimeType: "application/json",
      size: readFileSync(contextPath).byteLength,
      path: contextPath
    }],
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, CODEX_PATH: fakeCodexPath, CAPTURED_TURN_PATH: capturedTurnPath },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
    const prompt = turn.input[0].text;
    assert.match(prompt, /\[Browser Bridge context\]/);
    assert.match(prompt, /inspect that source directly before calling Browser Bridge/i);
    assert.match(prompt, /do not inspect the live tab merely to rediscover information already present/i);
    assert.doesNotMatch(prompt, /inspect the supplied tab.+before a broad source search/i);
    assert.match(prompt, /"tabId":42/);
    assert.match(prompt, /Set human attention score to 3/);
    assert.match(prompt, /AttentionScoreControl\.tsx/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner waits for completion after a retryable app-server error", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-retryable-error-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({
      method: "error",
      params: {
        error: { message: "Reconnecting... 2/5" },
        willRetry: true,
        threadId: "thread-1",
        turnId: "app-turn-1"
      }
    });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "fork created" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "fork the latest turn",
    contextForkRequest: true,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));

  assert.equal(exitCode, 0, stderr);
  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(entries.some((entry) => entry.event === "codex" && entry.data?.method === "error"));
  assert.equal(entries.some((entry) => entry.event === "error"), false);
  assert.equal(entries.find((entry) => entry.event === "result")?.data?.reply, "fork created");
  assert.equal(entries.at(-1)?.event, "done");
});

test("prompt runner distinguishes exhausted request retries from account quota failures", async (t) => {
  const cases = [
    {
      name: "generic 429 rejection",
      message: "exceeded retry limit, last status: 429 Too Many Requests",
      codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
      pending: false
    },
    {
      name: "explicit usage limit",
      message: "You've hit your usage limit. Try again after reset.",
      codexErrorInfo: "usageLimitExceeded",
      pending: true
    }
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-quota-classification-"));
      const fakeCodexPath = resolve(root, "fake-codex.mjs");
      const jobPath = resolve(root, "job.json");
      const logPath = resolve(root, "runner.ndjson");

      try {
        writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "error", params: {
      error: ${JSON.stringify({ message: scenario.message, codexErrorInfo: scenario.codexErrorInfo })},
      willRetry: false, threadId: "thread-1", turnId: "app-turn-1"
    } });
  }
});
`, "utf8");
        chmodSync(fakeCodexPath, 0o755);
        writeFileSync(jobPath, JSON.stringify({
          sessionId: "session-1",
          turnId: "turn-1",
          message: "test account quota classification",
          logPath,
          codexHome: resolve(root, "codex-home"),
          cwd: projectRoot
        }), "utf8");

        const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
          cwd: projectRoot,
          env: { ...process.env, CODEX_PATH: fakeCodexPath },
          stdio: ["ignore", "pipe", "pipe"]
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
        assert.equal(exitCode, scenario.pending ? 0 : 1, stderr);

        const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
        const pending = entries.find((entry) => entry.event === "pending");
        const error = entries.find((entry) => entry.event === "error");
        if (scenario.pending) {
          assert.equal(pending?.data?.reason, "rate_limit");
          assert.match(pending?.data?.message ?? "", /Usage limit reached/);
          assert.equal(error, undefined);
        } else {
          assert.equal(pending, undefined);
          assert.equal(error?.data?.message, scenario.message);
          assert.equal(entries.some((entry) => entry.event === "result"), false);
        }
        assert.ok(entries.some((entry) => entry.event === "done"));
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });
  }
});

test("prompt runner truncates a runaway command output stream without stopping the turn", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-command-output-limit-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const spawnShimPath = resolve(root, "spawn-shim.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");

  try {
    writeFileSync(spawnShimPath, `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  return command === process.env.CODEX_PATH
    ? originalSpawn(process.execPath, [command, ...args], options)
    : originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`, "utf8");
    writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/started", params: { item: { id: "command-1", type: "commandExecution", command: "rg recursive-log", status: "inProgress" } } });
    send({ method: "item/commandExecution/outputDelta", params: { itemId: "command-1", delta: "12345678" } });
    send({ method: "item/commandExecution/outputDelta", params: { itemId: "command-1", delta: "abcdefgh" } });
    send({ method: "item/commandExecution/outputDelta", params: { itemId: "command-1", delta: "discard-me" } });
    send({ method: "item/completed", params: { item: { id: "command-1", type: "commandExecution", command: "rg recursive-log", aggregatedOutput: "12345678abcd", exitCode: 0, status: "completed" } } });
    send({ method: "item/completed", params: { item: { id: "message-1", type: "agentMessage", text: "finished after truncated output" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed", items: [{ id: "message-1", type: "agentMessage", text: "finished after truncated output" }] } } });
  }
});

`, "utf8");
    chmodSync(fakeCodexPath, 0o755);

    writeFileSync(jobPath, JSON.stringify({
      sessionId: "session-1",
      turnId: "turn-1",
      message: "test runaway command output",
      logPath,
      codexHome: resolve(root, "codex-home"),
      cwd: projectRoot
    }), "utf8");

    const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(spawnShimPath).href, runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        RUNNER_COMMAND_OUTPUT_CAPTURE_LIMIT_CHARS: "12"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));

    assert.equal(exitCode, 0, `${stderr}\n${readFileSync(logPath, "utf8")}`);
    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(entries.some((entry) => entry.event === "error"), false);
    const truncatedItem = entries.find((entry) =>
      entry.event === "item" &&
      entry.data?.itemType === "command_execution" &&
      entry.data?.outputTruncated === true &&
      /truncated further command output after 12 characters/i.test(entry.data?.aggregatedOutput ?? "")
    );
    assert.ok(truncatedItem);
    assert.equal(JSON.stringify(entries).includes("discard-me"), false);
    assert.equal(entries.find((entry) => entry.event === "result")?.data?.reply, "finished after truncated output");
    assert.equal(entries.at(-1)?.event, "done");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner injects global MCP servers through thread config and links global skills into CODEX_HOME", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-global-tools-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const globalToolsPath = resolve(root, "global-agent-tools.json");
  const skillSource = resolve(root, "skill-source", "probe-skill");
  mkdirSync(skillSource, { recursive: true });
  writeFileSync(resolve(skillSource, "SKILL.md"), "---\nname: probe-skill\ndescription: probe\n---\n");
  writeFileSync(globalToolsPath, JSON.stringify({
    mcpServers: [{ name: "probe", transport: "stdio", command: process.execPath, args: ["probe.mjs"], env: { PROBE_TOKEN: "global-secret-value" } },
      { name: "claude_only", transport: "http", url: "https://example.com/mcp", providers: ["claude"] }],
    skills: [{ path: resolve(root, "skill-source") }]
  }));
  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CAPTURED_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1", turnId: "turn-1", message: "hello", executionMode: "default", approvalPolicy: "on-request",
    logPath, codexHome: resolve(root, "codex-home"), cwd: projectRoot, globalAgentToolsPath: globalToolsPath
  }), "utf8");
  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, CODEX_PATH: fakeCodexPath, CAPTURED_ARGS_PATH: capturedArgsPath, CAPTURED_THREAD_PATH: capturedThreadPath },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);
    const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
    assert.deepEqual(thread.config.mcp_servers.probe, { command: process.execPath, args: ["probe.mjs"], env: { PROBE_TOKEN: "global-secret-value" }, enabled: true });
    assert.equal(thread.config.mcp_servers.claude_only, undefined);
    assert.equal(thread.config.mcp_servers.session_inspector.enabled, false);
    assert.equal(readFileSync(capturedArgsPath, "utf8").includes("global-secret-value"), false);
    assert.equal(readFileSync(logPath, "utf8").includes("global-secret-value"), false);
    assert.equal(readFileSync(resolve(root, "codex-home", "skills", "probe-skill", "SKILL.md"), "utf8").includes("probe-skill"), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner injects force-plan metadata into model input without changing the stored prompt", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-todo-language-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CAPTURED_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "完成" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "請建立 todo plan，todo language 要跟返用戶 prompt",
    forcePlan: true,
    developerInstructions: FORCE_TODO_PLAN_DEVELOPER_INSTRUCTIONS,
    executionMode: "default",
    approvalPolicy: "on-request",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_ARGS_PATH: capturedArgsPath,
      CAPTURED_THREAD_PATH: capturedThreadPath,
      CAPTURED_TURN_PATH: capturedTurnPath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  const args = JSON.parse(readFileSync(capturedArgsPath, "utf8"));
  assert.ok(args.includes("app-server"));
  assert.ok(args.includes("mcp_servers.session_inspector.enabled=false"));
  assert.equal(thread.inspectorEnv.THREADEX_TODO_AGENT_ROLE, "planner");
  assert.match(thread.developerInstructions, /commentary and progress updates as plain natural-language prose only/i);
  assert.match(thread.developerInstructions, /Never wrap commentary in JSON/i);
  assert.match(thread.developerInstructions, /Threadex session ownership/i);
  assert.match(thread.developerInstructions, /Context Fork\/New task is explicit delegation/i);
  assert.match(thread.developerInstructions, /A parent remains an active working session after creating a fork/);
  assert.match(thread.developerInstructions, /Execute subsequent user requests in the receiving parent session/);
  assert.match(thread.developerInstructions, /that dependency alone does not authorize delegation/);
  assert.match(thread.developerInstructions, /Context preservation/i);
  assert.match(thread.developerInstructions, /substantive final response remains important/i);
  assert.match(thread.developerInstructions, /never run recursive file or text searches from a filesystem root, workspace root, or broad parent directory/i);
  assert.match(thread.developerInstructions, /Never broadly search Threadex runtime data/i);
  assert.match(thread.developerInstructions, /Code-file edit tracking/i);
  assert.match(thread.developerInstructions, /explicit prior permission for the specific alternative method and file scope/i);
  assert.match(thread.developerInstructions, /never silently fall back/i);
  assert.match(thread.developerInstructions, /use only native sub-agents \(the Claude Code Agent tool, Codex spawn_agent, or Antigravity invoke_subagent \/ run_workflow\) or Threadex sessions/);
  assert.match(thread.developerInstructions, /Do not assign, continue or rework work through Claude Code SendMessage, teammates, agent teams, or Antigravity swarm, which Threadex cannot track, unless genuinely necessary; then say why/);
  assert.match(thread.developerInstructions, /actor_steer only passes coordination context and never assigns work/);
  assert.match(thread.developerInstructions, /This grants no delegation permission/);
  assert.equal(thread.approvalPolicy, "on-request");
  assert.equal(thread.approvalsReviewer, "user");
  assert.equal(thread.config.mcp_servers.session_inspector.enabled, false);
  assert.equal(thread.config.mcp_servers.session_inspector.enabled, false);
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  assert.equal(turn.input[0].type, "text");
  assert.equal(
    turn.input[0].text,
    `請建立 todo plan，todo language 要跟返用戶 prompt\n\n${FORCE_TODO_PLAN_USER_SUFFIX}`
  );
  assert.match(turn.input[0].text, /Required for this turn: conduct one focused grill-me round/);
  assert.match(turn.input[0].text, /Do not use `update_plan`/);
  assert.match(turn.input[0].text, /operational metadata/);
  assert.equal(JSON.parse(readFileSync(jobPath, "utf8")).message, "請建立 todo plan，todo language 要跟返用戶 prompt");
  assert.match(turn.additionalContext.threadexTurn.value, /original user's actual task request/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Managed mode/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /compact status headline/);
  assert.match(turn.additionalContext.threadexTurn.value, /appended English force-plan suffix/);
  assert.match(turn.additionalContext.threadexTurn.value, /session-inspector todo_request_clarification/);
  assert.match(turn.additionalContext.threadexTurn.value, /todo_set_plan plans/);
  assert.match(turn.additionalContext.threadexTurn.value, /item title\/details/);
  assert.match(turn.additionalContext.threadexTurn.value, /activeStatus/);
  assert.match(turn.additionalContext.threadexTurn.value, /todo_add_message/);
  assert.match(turn.additionalContext.threadexTurn.value, /todo_add_comment status\/blocker\/note bodies/);
  assert.match(turn.additionalContext.threadexTurn.value, /nested split items/);
  assert.match(turn.additionalContext.threadexTurn.value, /todo_create_task/);
  assert.match(turn.additionalContext.threadexTurn.value, /TODO CLI PLAN COMPLETION AND MUTATION GATE/);
  assert.equal(
    turn.additionalContext.threadexTurn.value.match(/\[TODO CLI PLAN COMPLETION AND MUTATION GATE/g)?.length,
    1
  );
  assert.match(turn.additionalContext.threadexTurn.value, /MUST conduct exactly one focused grill-me round/);
  assert.match(turn.additionalContext.threadexTurn.value, /chronological, not a final-state check/);
  assert.deepEqual(turn.sandboxPolicy, { type: "readOnly", networkAccess: false });
  assert.equal(turn.approvalPolicy, "on-request");
});

test("prompt runner enables current-session recovery for an ordinary resumed thread", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-resume-recovery-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CAPTURED_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/resume") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: request.params.threadId } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  for (const managedMode of [false, true]) {
    writeFileSync(jobPath, JSON.stringify({
      sessionId: "local_session-1",
      turnId: "turn-1",
      threadId: "thread-1",
      message: "what about that earlier result?",
      managedMode,
      managedModePreviouslyEnabled: true,
      serverUrl: "http://127.0.0.1:8787",
      logPath,
      codexHome: resolve(root, "codex-home"),
      cwd: projectRoot
    }), "utf8");

    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        CAPTURED_ARGS_PATH: capturedArgsPath,
        CAPTURED_THREAD_PATH: capturedThreadPath,
        CAPTURED_TURN_PATH: capturedTurnPath,
        SESSION_INSPECTOR_MCP_MODE: "auto"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const args = JSON.parse(readFileSync(capturedArgsPath, "utf8")) as string[];
    assert.ok(args.includes("mcp_servers.session_inspector.enabled=false"));
    const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
    const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
    assert.equal(thread.threadId, "thread-1");
    assert.equal(thread.excludeTurns, true);
    assert.equal(turn.threadId, "thread-1");
    assert.match(thread.developerInstructions, /call recover_current_session/i);
    assert.match(thread.developerInstructions, /complete user prompts and final assistant responses/i);
    assert.doesNotMatch(thread.developerInstructions, /For Todo CLI planning|Use list_processes/);
    assert.doesNotMatch(turn.additionalContext?.threadexTurn?.value ?? "", /recover_current_session|THREADEX_WORKTREE_REVIEW/);
    const instructions = turn.additionalContext.threadexTurn.value;
    assert.match(instructions, /rank, triage or re-rate code review findings/);
    assert.match(instructions, /‘our review skill’/);
    assert.match(instructions, /Before sending the final answer, check it against the selected skill's output instructions/);
    assert.match(instructions, /one full JSON object with schemaVersion threadex-review\.v1 inside a single json fenced block/);
    assert.match(instructions, /Plain-text progress instructions apply to commentary only/);
    assert.match(instructions, /Honor the user's explicit choice of skill, method or output format/);
    assert.doesNotMatch(turn.input[0].text, /threadex-review\.v1/);
    if (managedMode) {
      assert.match(instructions, /Current Threadex Managed mode: ON/);
      assert.doesNotMatch(instructions, /Managed mode: OFF/);
    } else {
      assert.match(instructions, /Current Threadex Managed mode: OFF/);
      assert.match(instructions, /proactive delegation and sub-agent model selection no longer apply\. Whether to start native sub-agents and how to select their models now follow the execution platform and model defaults/);
      assert.match(instructions, /OFF does not prohibit native sub-agents or require the same or a different model/);
      assert.doesNotMatch(instructions, /do the work directly|do not choose a different model/i);
    }
  }
});

test("prompt runner treats force-plan requests as existing-plan follow-ups when todo items already exist", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-todo-existing-plan-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");
  const controlPosts: Array<Record<string, unknown>> = [];

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CAPTURED_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "Existing plan paused" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/api/sessions/session-1/todos") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        items: [{ id: "todo-1", title: "Existing plan item" }],
        control: { paused: false, pauseReason: null, pausedBy: null }
      }));
      return;
    }
    const requestChunks: Buffer[] = [];
    for await (const chunk of request) {
      // Consume callback bodies so the runner can reuse the connection.
      requestChunks.push(Buffer.from(chunk));
    }
    const bodyText = Buffer.concat(requestChunks).toString("utf8");
    if (request.method === "POST" && request.url === "/api/sessions/session-1/todos/control") {
      controlPosts.push(JSON.parse(bodyText) as Record<string, unknown>);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        items: [{ id: "todo-1", title: "Existing plan item" }],
        control: { paused: true, pauseReason: "Initial Todo CLI plan created for review. Execution has not started.", pausedBy: "agent" }
      }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "跟進 Todo CLI plan",
    forcePlan: true,
    executionMode: "default",
    approvalPolicy: "on-request",
    serverUrl: `http://127.0.0.1:${address.port}`,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  let stderr = "";
  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_ARGS_PATH: capturedArgsPath,
      CAPTURED_THREAD_PATH: capturedThreadPath,
      CAPTURED_TURN_PATH: capturedTurnPath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  try {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    await new Promise<void>((resolveExit, rejectExit) => {
      child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
    });
  } finally {
    if (!child.killed) {
      child.kill("SIGTERM");
    }
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  const args = JSON.parse(readFileSync(capturedArgsPath, "utf8"));
  assert.equal(args.some((arg: string) => arg.includes("tools.todo_set_plan.approval_mode")), false);
  assert.deepEqual(controlPosts, [{
    paused: true,
    pauseReason: "Initial Todo CLI plan created for review. Execution has not started.",
    actor: "agent"
  }]);

  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  assert.equal(thread.approvalPolicy, "on-request");
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  assert.equal(turn.input[0].text, "跟進 Todo CLI plan");
  assert.match(turn.additionalContext.threadexTurn.value, /Todo CLI plan already exists/);
  assert.match(turn.additionalContext.threadexTurn.value, /Do not call todo_set_plan/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /TODO CLI PLAN COMPLETION AND MUTATION GATE/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /first task-related action MUST/);
});

test("prompt runner retries then rejects force-plan turns that omit the initial grill-me call", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-todo-gate-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const turnStartsPath = resolve(root, "turn-starts.txt");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let turnNumber = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    turnNumber += 1;
    appendFileSync(process.env.TURN_STARTS_PATH, JSON.stringify(request.params.input[0].text) + "\\n");
    const turnId = "app-turn-" + turnNumber;
    send({ id: request.id, result: { turn: { id: turnId } } });
    send({ method: "item/completed", params: { item: { id: "answer-" + turnNumber, type: "agentMessage", text: "No MCP plan" } } });
    send({ method: "turn/completed", params: { turn: { id: turnId, status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      // Consume callback bodies so the runner can reuse the connection.
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(request.method === "GET" ? JSON.stringify({ items: [] }) : JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "建立 Todo CLI plan",
    forcePlan: true,
    executionMode: "default",
    approvalPolicy: "on-request",
    serverUrl: `http://127.0.0.1:${address.port}`,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, TURN_STARTS_PATH: turnStartsPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));

  assert.equal(exitCode, 1, stderr);
  const turnInputs = readFileSync(turnStartsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(turnInputs.length, 2);
  assert.equal(turnInputs[0], `建立 Todo CLI plan\n\n${FORCE_TODO_PLAN_USER_SUFFIX}`);
  assert.match(turnInputs[1], /^The required initial Todo CLI grill-me round is still missing for this turn\./);
  assert.equal(turnInputs[1].includes(FORCE_TODO_PLAN_USER_SUFFIX), false);
  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.some((entry) => entry.event === "result"), false);
  assert.equal(entries.some((entry) => entry.event === "error" && /without recording the required initial grill-me clarification successfully/.test(entry.data?.message)), true);
});

test("prompt runner turns grill-me answers into a Todo CLI plan", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-todo-gate-created-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const turnStartsPath = resolve(root, "turn-starts.txt");
  let todoFetches = 0;
  const controlPosts: Array<Record<string, unknown>> = [];

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    appendFileSync(process.env.TURN_STARTS_PATH, JSON.stringify(request.params.input[0].text) + "\\n");
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "Plan created" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  const server = createServer(async (request, response) => {
    const requestChunks: Buffer[] = [];
    for await (const chunk of request) {
      // Consume callback bodies so the runner can reuse the connection.
      requestChunks.push(Buffer.from(chunk));
    }
    const bodyText = Buffer.concat(requestChunks).toString("utf8");
    if (request.method === "GET" && request.url === "/api/sessions/session-1/todos") {
      todoFetches += 1;
      const items = todoFetches === 1 ? [] : [{ id: "todo-1", title: "Created plan item" }];
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        items,
        control: todoFetches === 1
          ? {
              paused: true,
              pauseReason: "Todo CLI plan needs clarification before it can be created.",
              pausedBy: "agent",
              context: JSON.stringify({ clarificationQuestions: ["Which outcome matters most?"] }),
              updated: "2026-08-17T10:00:00.000Z"
            }
          : { paused: false, pauseReason: null, pausedBy: null, updated: "2026-08-17T10:01:00.000Z" }
      }));
      return;
    }
    if (request.method === "POST" && request.url === "/api/sessions/session-1/todos/control") {
      controlPosts.push(JSON.parse(bodyText) as Record<string, unknown>);
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        items: [{ id: "todo-1", title: "Created plan item" }],
        control: { paused: true, pauseReason: "Initial Todo CLI plan created for review. Execution has not started.", pausedBy: "agent" }
      }));
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "建立 Todo CLI plan",
    forcePlan: true,
    todoPlanClarificationPending: true,
    executionMode: "default",
    approvalPolicy: "on-request",
    serverUrl: `http://127.0.0.1:${address.port}`,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, TURN_STARTS_PATH: turnStartsPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));

  assert.equal(exitCode, 0, stderr);
  const turnInputs = readFileSync(turnStartsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(turnInputs.length, 1);
  assert.equal(turnInputs[0], `建立 Todo CLI plan\n\n${CONTINUE_TODO_PLAN_USER_SUFFIX}`);
  assert.deepEqual(controlPosts, [{
    paused: true,
    pauseReason: "Initial Todo CLI plan created for review. Execution has not started.",
    actor: "agent"
  }]);
  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.some((entry) => entry.event === "error"), false);
  assert.equal(entries.some((entry) => entry.event === "result"), true);
  assert.equal(entries.some((entry) => entry.event === "todo.force_plan_paused"), true);
});

test("prompt runner supplies the context-fork create_task CLI command", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-context-fork-tool-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "created" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "開 child task",
    contextForkRequest: true,
    childExecutionMode: "loop",
    childManagedMode: true,
    approvalPolicy: "on-request",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const forkSpawnShimPath = resolve(root, "fork-spawn-shim.mjs");
  writeFileSync(forkSpawnShimPath, `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  return command === process.env.CODEX_PATH
    ? originalSpawn(process.execPath, [command, ...args], options)
    : originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`, "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(forkSpawnShimPath).href, runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_THREAD_PATH: capturedThreadPath,
      CAPTURED_TURN_PATH: capturedTurnPath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  assert.equal(thread.config.mcp_servers.session_inspector.enabled, false);
  assert.equal(thread.inspectorEnv.THREADEX_CHILD_EXECUTION_MODE, "loop");
  assert.equal(thread.inspectorEnv.THREADEX_CHILD_MANAGED_MODE, "1");
  assert.match(thread.developerInstructions, /Never wrap commentary in JSON/i);
  assert.match(thread.developerInstructions, /Context Fork\/New task is explicit delegation/i);
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  assert.equal(turn.input[0].text, `開 child task\n\n${CONTEXT_FORK_USER_SUFFIX}`);
  assert.match(turn.additionalContext.threadexTurn.value, /session-inspector create_task/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /mcp__session_inspectorcreate_task/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Use get_session with sessionId or threadId/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /For Todo CLI planning/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Use list_processes for a compact view/);
  assert.equal(turn.sandboxPolicy.type, thread.sandbox === "workspace-write" ? "workspaceWrite" : thread.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly");
  assert.equal(turn.approvalPolicy, thread.approvalPolicy);
});

test("prompt runner runs Full access Codex turns without approvals or a sandbox", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-full-access-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "inspect the ministack container",
    approvalPolicy: "never",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const spawnShimPath = resolve(root, "spawn-shim.mjs");
  writeFileSync(spawnShimPath, `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  return command === process.env.CODEX_PATH
    ? originalSpawn(process.execPath, [command, ...args], options)
    : originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`, "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(spawnShimPath).href, runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, CAPTURED_THREAD_PATH: capturedThreadPath, CAPTURED_TURN_PATH: capturedTurnPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  assert.equal(thread.approvalPolicy, "never");
  assert.equal(thread.sandbox, "danger-full-access");
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  assert.equal(turn.approvalPolicy, "never");
  assert.deepEqual(turn.sandboxPolicy, { type: "dangerFullAccess" });
});

test("prompt runner retries an ignored context fork and verifies that a child session was created", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-context-fork-gate-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const turnStartsPath = resolve(root, "turn-starts.ndjson");
  let childFetchCount = 0;

  const server = createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/api/sessions/session-1/children") {
      childFetchCount += 1;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({
        sessionId: "session-1",
        children: childFetchCount >= 3 ? [{ id: "local_child-1" }] : []
      }));
      return;
    }
    for await (const _chunk of request) {
      // Drain runner callback bodies before acknowledging them.
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
let turnCount = 0;
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    turnCount += 1;
    appendFileSync(process.env.TURN_STARTS_PATH, JSON.stringify({
      text: request.params.input[0].text,
      turnContext: request.params.additionalContext?.threadexTurn?.value ?? ""
    }) + "\\n");
    const turnId = "app-turn-" + turnCount;
    send({ id: request.id, result: { turn: { id: turnId } } });
    send({ method: "item/completed", params: { item: { id: "answer-" + turnCount, type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: turnId, status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "開 child task",
    contextForkRequest: true,
    serverUrl: `http://127.0.0.1:${address.port}`,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, TURN_STARTS_PATH: turnStartsPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));

  assert.equal(exitCode, 0, stderr);
  assert.equal(childFetchCount, 3);
  const turnStarts = readFileSync(turnStartsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { text: string; turnContext: string });
  assert.equal(turnStarts.length, 2);
  assert.equal(turnStarts[0].text, `開 child task\n\n${CONTEXT_FORK_USER_SUFFIX}`);
  assert.equal(turnStarts[0].turnContext.match(/\[CONTEXT FORK REQUEST\]/g)?.length, 1);
  assert.match(turnStarts[1].text, /required Threadex child task is still missing/i);
  assert.match(turnStarts[1].text, /session-inspector create_task exactly once/);
  assert.match(turnStarts[1].text, /Do not call spawn_agent/);
  assert.ok(turnStarts[1].text.includes(CONTEXT_FORK_USER_SUFFIX));
  assert.equal(turnStarts[1].turnContext.match(/\[CONTEXT FORK REQUEST\]/g)?.length, 1, "retry phase should not duplicate the context-fork orchestration block");
  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.some((entry) => entry.event === "error"), false);
  assert.equal(entries.some((entry) => entry.event === "result"), true);
  assert.deepEqual(
    entries.find((entry) => entry.event === "context_fork.child_created")?.data?.childSessionIds,
    ["local_child-1"]
  );
});

for (const scenario of ["user", "startup", "automation"]) {
const duringStartup = scenario === "startup", automation = scenario === "automation";
test(`prompt runner forwards ${scenario} control messages with source preserved`, async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-steer-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const controlPath = resolve(root, "controls.ndjson");
  const controlResultDir = resolve(root, "results");
  const capturedSteerPath = resolve(root, "captured-steer.json");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");
  const capturedGoalPath = resolve(root, "captured-goal.json");
  const commandId = "steer-command-1";
  let releaseSteerCallback!: () => void;
  let releaseCompletionCallback!: () => void;
  const steerCallbackGate = new Promise<void>((resolveGate) => { releaseSteerCallback = resolveGate; });
  const completionCallbackGate = new Promise<void>((resolveGate) => { releaseCompletionCallback = resolveGate; });
  let completionCallbackWaiting = false;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const update = body ? JSON.parse(body) : {};
    if (update.event === "developer_instructions" && update.data?.target === "steer") await steerCallbackGate;
    if (update.event === "codex" && update.data?.method === "turn/completed") {
      completionCallbackWaiting = true;
      await completionCallbackGate;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  t.after(() => {
    releaseSteerCallback();
    releaseCompletionCallback();
    server.closeAllConnections();
    server.close();
  });
  const controlMessage = `${JSON.stringify({
    id: commandId,
    source: automation ? "automation" : "user",
    message: "focus on the server path",
    developerInstructions: "Force plan steps for this steer.",
    attachments: []
  })}\n`;
  if (duringStartup) appendFileSync(controlPath, controlMessage);
  const spawnShimPath = resolve(root, "spawn-shim.mjs");
  writeFileSync(spawnShimPath, `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  return command === process.env.CODEX_PATH
    ? originalSpawn(process.execPath, [command, ...args], options)
    : originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`, "utf8");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const capturedPath = process.env.CAPTURED_STEER_PATH;
const capturedArgsPath = process.env.CAPTURED_ARGS_PATH;
const capturedThreadPath = process.env.CAPTURED_THREAD_PATH;
const capturedTurnPath = process.env.CAPTURED_TURN_PATH;
const capturedGoalPath = process.env.CAPTURED_GOAL_PATH;
writeFileSync(capturedArgsPath, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(capturedThreadPath, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/set") {
    writeFileSync(capturedGoalPath, JSON.stringify(request.params));
    send({ id: request.id, result: { goal: request.params } });
  }
  if (request.method === "turn/start") {
    writeFileSync(capturedTurnPath, JSON.stringify(request.params));
    setTimeout(() => send({ id: request.id, result: { turn: { id: "app-turn-1" } } }), ${duringStartup ? 400 : 0});
  }
  if (request.method === "turn/steer") {
    writeFileSync(capturedPath, JSON.stringify(request.params));
    send({ id: request.id, result: { turnId: "app-turn-1" } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
  if (request.method === "thread/inject_items") {
    if (request.params.items[0].role !== "assistant" || !request.params.items[0].content[0].text.includes("focus on the server path")) process.exit(5);
    send({ id: request.id, result: {} });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "initial prompt",
    managedMode: true,
    startupSnapshot: "[STARTUP]\npwd: /tmp/workspace\n[END STARTUP]",
    contextParentSessionId: "local_parent-1",
    executionMode: "goal",
    serverUrl: `http://127.0.0.1:${address.port}`,
    approvalPolicy: "granular",
    skills: [{ name: "test-skill", path: "/skills/test-skill/SKILL.md" }],
    logPath,
    controlPath,
    controlResultDir,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(spawnShimPath).href, runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_STEER_PATH: capturedSteerPath,
      CAPTURED_ARGS_PATH: capturedArgsPath,
      CAPTURED_THREAD_PATH: capturedThreadPath,
      CAPTURED_TURN_PATH: capturedTurnPath,
      CAPTURED_GOAL_PATH: capturedGoalPath,
      SESSION_INSPECTOR_MCP_MODE: "off"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  t.after(() => { if (child.exitCode === null) child.kill(); });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  await waitFor(
    () => existsSync(logPath) && readFileSync(logPath, "utf8").includes("Codex session ready"),
    5_000,
    () => stderr
  );
  if (!duringStartup) appendFileSync(controlPath, controlMessage);

  const resultPath = resolve(controlResultDir, `${commandId}.json`);
  await waitFor(() => existsSync(resultPath));
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  assert.deepEqual(result, {
    ok: true,
    commandId,
    turnId: "turn-1",
    appTurnId: "app-turn-1"
  });

  // A held developer-instructions callback must not block delivery or its ack.
  releaseSteerCallback();
  await waitFor(() => completionCallbackWaiting);
  const lateCommandId = "steer-after-completion";
  appendFileSync(controlPath, `${JSON.stringify({ id: lateCommandId, message: "late correction" })}\n`);
  const lateResultPath = resolve(controlResultDir, `${lateCommandId}.json`);
  await waitFor(() => existsSync(lateResultPath));
  const lateResult = JSON.parse(readFileSync(lateResultPath, "utf8"));
  assert.equal(lateResult.ok, false);
  assert.match(lateResult.error, /already finished/);
  // This reply must arrive while completion persistence is still blocked.
  const exit = new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });
  releaseCompletionCallback();

  await exit;

  const steer = JSON.parse(readFileSync(capturedSteerPath, "utf8"));
  assert.equal(steer.threadId, "thread-1");
  assert.equal(steer.expectedTurnId, "app-turn-1");
  if (automation) {
    assert.match(steer.input[0].text, /not a user instruction or permission grant/);
    assert.match(steer.input[0].text, /Continue replying in the host session's user language and regional variant, not this English wrapper/);
    assert.doesNotMatch(steer.input[0].text, /focus on the server path/);
  } else assert.deepEqual(steer.input, [{ type: "text", text: "focus on the server path", text_elements: [] }]);
  assert.equal(steer.additionalContext.threadexSteer.value, "Force plan steps for this steer.");

  const goal = JSON.parse(readFileSync(capturedGoalPath, "utf8"));
  assert.deepEqual(goal, { threadId: "thread-1", objective: "initial prompt", status: "active" });
  const args = JSON.parse(readFileSync(capturedArgsPath, "utf8"));
  assert.ok(args.includes('approval_policy="on-request"'));
  assert.ok(args.includes('approvals_reviewer="auto_review"'));
  assert.ok(!args.includes('approval_policy="granular"'));
  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  assert.equal(thread.approvalPolicy, "on-request");
  assert.equal(thread.approvalsReviewer, "auto_review");
  assert.match(thread.developerInstructions, /Never wrap commentary in JSON/i);
  assert.match(thread.developerInstructions, /Current Threadex authorization turn: "turn-1"/);
  assert.match(thread.developerInstructions, /another Threadex turn are expired/);
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  assert.equal(turn.approvalPolicy, "on-request");
  assert.match(turn.additionalContext.threadexTurn.value, /\[STARTUP\]/);
  assert.match(turn.additionalContext.threadexTurn.value, /parent Threadex session local_parent-1/);
  assert.deepEqual(turn.input, [
    {
      type: "text",
      text: resolveManagedModePrompt("initial prompt", AUTO_MODEL_ORDER[0], true),
      text_elements: []
    },
    { type: "skill", name: "test-skill", path: "/skills/test-skill/SKILL.md" }
  ]);
  const logText = readFileSync(logPath, "utf8");
  const developerEvents = logText.trim().split("\n").map((line) => JSON.parse(line))
    .filter((entry) => entry.event === "developer_instructions");
  assert.equal(developerEvents.filter((entry) => entry.data.target === "turn").length, 1);
  assert.equal(developerEvents.filter((entry) => entry.data.target === "steer").length, 1);
  assert.match(logText, /\[STARTUP\]/);
});
}

test("goal mode writes overlong objectives to temp file context", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-long-goal-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedGoalPath = resolve(root, "captured-goal.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");
  const longGoal = [
    "Long child handoff goal.",
    "x".repeat(4200),
    "Verify the final result."
  ].join("\n");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/set") {
    writeFileSync(process.env.CAPTURED_GOAL_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { goal: request.params } });
  }
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: longGoal,
    executionMode: "goal",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_GOAL_PATH: capturedGoalPath,
      CAPTURED_TURN_PATH: capturedTurnPath,
      SESSION_INSPECTOR_MCP_MODE: "off"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const goal = JSON.parse(readFileSync(capturedGoalPath, "utf8"));
  assert.equal(goal.threadId, "thread-1");
  assert.equal(goal.status, "active");
  assert.match(goal.objective, /full goal objective is \d+ characters and was written to /);
  assert.doesNotMatch(goal.objective, /x{100}/);

  const goalFilePath = goal.objective
    .split("\n")[0]
    .replace(/^The full goal objective is \d+ characters and was written to /, "")
    .replace(/\.$/, "");
  assert.ok(existsSync(goalFilePath));
  assert.match(readFileSync(goalFilePath, "utf8"), /x{100}/);

  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  const text = turn.input[0].text;
  assert.doesNotMatch(text, /\[SERVER-PROVIDED LONG GOAL OBJECTIVE\]/);
  assert.match(text, new RegExp(goalFilePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(text, /x{100}/);
  assert.match(turn.additionalContext.threadexTurn.value, /\[SERVER-PROVIDED LONG GOAL OBJECTIVE\]/);
  assert.match(turn.additionalContext.threadexTurn.value, new RegExp(goalFilePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /x{100}/);
});

test("actor model IDs and effort reach Codex thread start/resume and turn start", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-model-62-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const capturedRequestsPath = resolve(root, "requests.ndjson");
  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const send = value => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", line => {
  const request = JSON.parse(line);
  appendFileSync(process.env.CAPTURED_REQUESTS_PATH, JSON.stringify(request) + "\\n");
  if (request.method === "initialize" || request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "thread/start" || request.method === "thread/resume") send({ id: request.id, result: { thread: { id: "thread-62" } } });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "turn-62" } } });
    send({ method: "item/completed", params: { item: { id: "answer", type: "agentMessage", text: "done" } } });
    send({ method: "turn/completed", params: { turn: { id: "turn-62", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  try {
    for (const [model, effort] of [["gpt-6.2-sol", "ultra"], ["gpt-6.2-astra", "high"], ["gpt-6.2-astra", "xhigh"], ["gpt-6.1-terra", "max"]]) {
      for (const resume of [false, true]) {
        writeFileSync(capturedRequestsPath, "");
        writeFileSync(jobPath, JSON.stringify({ sessionId: "session-62", turnId: "turn-62", model,
          ...(resume ? { threadId: "thread-62" } : {}), modelReasoningEffort: effort, message: "Check model forwarding",
          logPath: resolve(root, "runner.ndjson"), codexHome: resolve(root, "codex-home"), cwd: projectRoot }));
        const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
          cwd: projectRoot, env: { ...process.env, CODEX_PATH: fakeCodexPath, CAPTURED_REQUESTS_PATH: capturedRequestsPath,
            SESSION_INSPECTOR_MCP_MODE: "off" }, stdio: ["ignore", "pipe", "pipe"]
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", chunk => { stderr += chunk; });
        const exitCode = await new Promise<number | null>(resolveExit => child.once("exit", resolveExit));
        assert.equal(exitCode, 0, stderr);
        const requests = readFileSync(capturedRequestsPath, "utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.equal(requests.find(request => request.method === (resume ? "thread/resume" : "thread/start")).params.model, model);
        const turn = requests.find(request => request.method === "turn/start").params;
        assert.equal(turn.model, model);
        assert.equal(turn.effort, effort);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("auto model continues the same request in a stronger second phase", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-auto-model-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedTurnsPath = resolve(root, "captured-turns.ndjson");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const mockFetchPath = resolve(root, "mock-fetch.mjs");
  const serverUrl = "http://threadex.test";
  writeFileSync(mockFetchPath, `
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if ((init.method ?? "GET") === "GET" && url.endsWith("/api/session-auto-model/session-1")) {
    return new Response(JSON.stringify({
      sessionId: "session-1",
      enabled: true,
      model: "gpt-5.6-sol",
      effort: "xhigh",
      revision: 1,
      updated: new Date().toISOString()
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
};
`, "utf8");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";
let turn = 0;
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    turn += 1;
    appendFileSync(process.env.CAPTURED_TURNS_PATH, JSON.stringify(request.params) + "\\n");
    send({ id: request.id, result: { turn: { id: "app-turn-" + turn } } });
    send({ method: "item/completed", params: { item: { id: "answer-" + turn, type: "agentMessage", text: "phase " + turn } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-" + turn, status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "make the architecture decision",
    model: "gpt-5.6-luna",
    modelReasoningEffort: "high",
    autoModelEnabled: true,
    autoModelRevision: 0,
    autoModelPromptFullVersion: true,
    serverUrl,
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", mockFetchPath, "--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        CAPTURED_THREAD_PATH: capturedThreadPath,
        CAPTURED_TURNS_PATH: capturedTurnsPath,
        SESSION_INSPECTOR_MCP_MODE: "off"
      },
      stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const turns = readFileSync(capturedTurnsPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  assert.equal(thread.config.mcp_servers.session_inspector.enabled, false);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].model, "gpt-5.6-luna");
  assert.equal(turns[0].effort, "high");
  assert.equal(turns[0].input[0].text, "make the architecture decision");
  assert.match(turns[0].additionalContext.threadexTurn.value, /\[AUTO MODEL\]/);
  assert.ok(turns[0].additionalContext.threadexTurn.value.includes(`Available upgrades are ${AUTO_MODEL_ORDER.join(", ")}`));
  assert.match(turns[0].additionalContext.threadexTurn.value, /session-inspector upgrade_model/);
  assert.equal(turns[1].model, "gpt-5.6-sol");
  assert.equal(turns[1].effort, "xhigh");
  assert.equal(turns[1].input[0].text, "make the architecture decision");
  assert.match(turns[1].additionalContext.threadexTurn.value, /AUTO MODEL CONTINUATION/);
  assert.match(turns[1].additionalContext.threadexTurn.value, /Current setting: gpt-5\.6-sol \/ xhigh/);
  assert.doesNotMatch(turns[1].additionalContext.threadexTurn.value, /Available upgrades are/);
  assert.match(readFileSync(logPath, "utf8"), /auto_model\.phase_transition/);
});

test("runner callbacks persist file changes before the terminal result", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-callback-order-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const mockFetchPath = resolve(root, "mock-fetch.mjs");
  const callbackLogPath = resolve(root, "callbacks.ndjson");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");

  writeFileSync(mockFetchPath, `
import { appendFileSync } from "node:fs";
globalThis.fetch = async (_input, init = {}) => {
  const entry = JSON.parse(String(init.body));
  if (entry.event === "item") {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  appendFileSync(process.env.CALLBACK_LOG_PATH, JSON.stringify({
    jsonlIndex: entry.jsonlIndex,
    event: entry.event,
    itemType: entry.data?.itemType,
    authoritative: entry.data?.authoritative,
    changedPaths: entry.data?.changes?.map((change) => change.path),
    method: entry.data?.method
  }) + "\\n");
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
};
`, "utf8");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: {
      id: "change-1",
      type: "fileChange",
      status: "completed",
      changes: [{ path: "src/client/App.tsx", kind: "update" }]
    } } });
    send({ method: "item/completed", params: { item: {
      id: "answer-1",
      type: "agentMessage",
      text: "done"
    } } });
    send({ method: "turn/diff/updated", params: {
      threadId: "thread-1",
      turnId: "app-turn-1",
      diff: [
        "diff --git a/src/net-a.ts b/src/net-a.ts",
        "--- a/src/net-a.ts",
        "+++ b/src/net-a.ts",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "diff --git a/src/net-b.ts b/src/net-b.ts",
        "--- a/src/net-b.ts",
        "+++ b/src/net-b.ts",
        "@@ -1 +1 @@",
        "-old",
        "+new"
      ].join("\\n")
    } });
    send({ method: "item/completed", params: { threadId: "thread-1", turnId: "app-turn-1", item: {
      id: "failed-edit", type: "fileChange", status: "failed",
      changes: [{ path: "denied.ts", kind: "update" }]
    } } });
    send({ method: "turn/diff/updated", params: { threadId: "thread-1", turnId: "app-turn-1", diff: "" } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "edit the client",
    executionMode: "default",
    serverUrl: "http://threadex.test",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", mockFetchPath, "--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CALLBACK_LOG_PATH: callbackLogPath,
      SESSION_INSPECTOR_MCP_MODE: "off"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const callbacks = readFileSync(callbackLogPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const fileChangeIndex = callbacks.findIndex((callback) => callback.event === "item" && callback.itemType === "file_change");
  const authoritativeIndex = callbacks.findIndex((callback) => callback.event === "item" && callback.authoritative === true);
  const turnCompletedIndex = callbacks.findIndex(
    (callback) => callback.event === "codex" && callback.method === "turn/completed"
  );
  const resultIndex = callbacks.findIndex((callback) => callback.event === "result");
  assert.ok(fileChangeIndex >= 0);
  assert.ok(authoritativeIndex > fileChangeIndex);
  assert.deepEqual(callbacks[authoritativeIndex].changedPaths, ["src/net-a.ts", "src/net-b.ts"]);
  assert.equal(callbacks.filter((callback) => callback.authoritative === true).length, 1);
  assert.ok(turnCompletedIndex > fileChangeIndex);
  assert.ok(turnCompletedIndex > authoritativeIndex);
  assert.ok(resultIndex > fileChangeIndex);
});

test("prompt runner accumulates main and sub-agent turn diffs into one turn Changes item", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-subagent-diffs-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const diff = (...files: Array<[string, string[]]>) => files.map(([path, added]) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,${added.length + 1} @@\n old\n${added.map((line) => `+${line}`).join("\n")}`
  ).join("\n");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const diff = ${JSON.stringify({
    main: diff(["src/main.ts", ["a"]]),
    childA: diff(["src/shared.ts", ["a1"]], ["src/child-a.ts", ["a"]]),
    childB: diff(["src/shared.ts", ["a1", "b1", "b2"]]),
    childBLate: diff(["src/shared.ts", ["a1", "b1", "b2"]], ["src/late.ts", ["x", "y"]])
  })};
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "root-thread" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "root-turn" } } });
    send({ method: "turn/started", params: { threadId: "root-thread", turn: { id: "root-turn", status: "inProgress", items: [] } } });
    for (const child of ["child-a", "child-b"]) {
      send({ method: "thread/started", params: { thread: { id: child + "-thread", parentThreadId: "root-thread" } } });
      send({ method: "turn/started", params: { threadId: child + "-thread", turn: { id: child + "-turn", rootTurnId: "root-turn", status: "inProgress", items: [] } } });
    }
    send({ method: "turn/diff/updated", params: { threadId: "root-thread", turnId: "root-turn", diff: diff.main } });
    send({ method: "turn/diff/updated", params: { threadId: "child-a-thread", turnId: "child-a-turn", diff: diff.childA } });
    send({ method: "turn/diff/updated", params: { threadId: "child-b-thread", turnId: "child-b-turn", diff: diff.childB } });
    send({ method: "item/completed", params: { threadId: "root-thread", turnId: "root-turn",
      item: { id: "root-answer", type: "agentMessage", text: "root final" } } });
    // A sub-agent still working after the main answer keeps accumulating.
    send({ method: "turn/diff/updated", params: { threadId: "child-b-thread", turnId: "child-b-turn", diff: diff.childBLate } });
    send({ method: "turn/completed", params: { threadId: "root-thread", turn: { id: "root-turn", status: "completed", items: [
      { id: "root-answer", type: "agentMessage", text: "root final" }
    ] } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1", turnId: "manager-turn", message: "delegate edits",
    logPath, codexHome: resolve(root, "codex-home"), cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, SESSION_INSPECTOR_MCP_MODE: "off" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  assert.equal(exitCode, 0, stderr);

  const authoritative = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    .filter((entry) => entry.event === "item" && entry.data?.authoritative === true)
    .map((entry) => entry.data);
  assert.equal(authoritative.length, 4);
  assert.ok(authoritative.every((item) => item.id === "turn-diff:root-turn" && item.originThreadId === "root-thread"));
  const final = authoritative.at(-1);
  assert.deepEqual(final.turnDiffSources, ["root-turn", "child-a-turn", "child-b-turn"]);
  // src/shared.ts is edited by both sub-agents and counted once, from the latest snapshot.
  assert.deepEqual(final.changes.map((change: { path: string }) => change.path),
    ["src/main.ts", "src/shared.ts", "src/child-a.ts", "src/late.ts"]);
  assert.match(final.changes[1].diff, /\+b2/);
});

test("prompt runner attributes multiplexed child items without mutating root turn state", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-child-attribution-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    send({ id: request.id, result: { thread: { id: "root-thread" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "root-turn" } } });
    send({ method: "turn/started", params: {
      threadId: "root-thread",
      turn: { id: "root-turn", status: "inProgress", items: [] }
    } });
    send({ method: "thread/started", params: {
      thread: { id: "child-thread", parentThreadId: "root-thread" }
    } });
    send({ method: "turn/started", params: {
      threadId: "child-thread",
      turn: { id: "child-turn", status: "inProgress", items: [] }
    } });
    send({ method: "item/started", params: {
      threadId: "child-thread",
      turnId: "child-turn",
      item: { id: "shared-item", type: "agentMessage", text: "child:" }
    } });
    send({ method: "item/started", params: {
      threadId: "root-thread",
      turnId: "root-turn",
      item: { id: "shared-item", type: "agentMessage", text: "root:" }
    } });
    send({ method: "item/agentMessage/delta", params: {
      threadId: "child-thread", turnId: "child-turn", itemId: "shared-item", delta: "delta"
    } });
    send({ method: "item/agentMessage/delta", params: {
      threadId: "root-thread", turnId: "root-turn", itemId: "shared-item", delta: "delta"
    } });
    send({ method: "item/completed", params: {
      threadId: "child-thread",
      turnId: "child-turn",
      item: { id: "child-answer", type: "agentMessage", text: "child final" }
    } });
    send({ method: "thread/tokenUsage/updated", params: {
      threadId: "child-thread", turnId: "child-turn",
      tokenUsage: { last: { inputTokens: 999, outputTokens: 999 } }
    } });
    send({ method: "error", params: {
      threadId: "child-thread", turnId: "child-turn", willRetry: false,
      error: { message: "child-only failure" }
    } });
    send({ method: "turn/completed", params: {
      threadId: "child-thread",
      turn: { id: "child-turn", status: "completed", items: [
        { id: "child-answer", type: "agentMessage", text: "child final" }
      ] }
    } });
    send({ method: "thread/tokenUsage/updated", params: {
      threadId: "root-thread", turnId: "root-turn",
      tokenUsage: { last: { inputTokens: 12, outputTokens: 4 }, total: { inputTokens: 1012, outputTokens: 104 } }
    } });
    // A second request and its duplicate notification must be counted once,
    // without charging the inherited thread counter or the child thread.
    for (let index = 0; index < 2; index++) send({ method: "thread/tokenUsage/updated", params: {
      threadId: "root-thread", turnId: "root-turn",
      tokenUsage: { last: { inputTokens: 20, outputTokens: 6 }, total: { inputTokens: 1032, outputTokens: 110 } }
    } });
    send({ method: "item/completed", params: {
      threadId: "root-thread",
      turnId: "root-turn",
      item: { id: "root-answer", type: "agentMessage", text: "root final" }
    } });
    send({ method: "turn/completed", params: {
      threadId: "root-thread",
      turn: { id: "root-turn", status: "completed", items: [
        { id: "root-answer", type: "agentMessage", text: "root final" }
      ] }
    } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "manager-turn",
    message: "delegate some work",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: { ...process.env, CODEX_PATH: fakeCodexPath, SESSION_INSPECTOR_MCP_MODE: "off" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  assert.equal(exitCode, 0, stderr);

  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const nativeTurnLinks = entries
    .filter((entry) => entry.event === "runner.native_turn_link")
    .map((entry) => entry.data);
  assert.deepEqual(nativeTurnLinks.map((link) => ({
    sessionId: link?.sessionId,
    turnId: link?.turnId,
    threadId: link?.threadId,
    nativeTurnId: link?.nativeTurnId
  })), [{
    sessionId: "session-1",
    turnId: "manager-turn",
    threadId: "root-thread",
    nativeTurnId: "root-turn"
  }]);
  const result = entries.find((entry) => entry.event === "result")?.data;
  assert.deepEqual({
    threadId: result?.threadId,
    appTurnId: result?.appTurnId,
    reply: result?.reply,
    tokenIn: result?.tokenIn,
    tokenOut: result?.tokenOut
  }, {
    threadId: "root-thread",
    appTurnId: "root-turn",
    reply: "root final",
    tokenIn: 32,
    tokenOut: 10
  });
  assert.equal(entries.some((entry) => entry.event === "error"), false);

  const updatedItems = entries
    .filter((entry) => entry.event === "item" && entry.data?.id === "shared-item" && entry.data?.eventType === "item.updated")
    .map((entry) => entry.data);
  assert.deepEqual(updatedItems.map((item) => ({
    threadId: item.originThreadId,
    turnId: item.originTurnId,
    text: item.text
  })), [
    { threadId: "child-thread", turnId: "child-turn", text: "child:delta" },
    { threadId: "root-thread", turnId: "root-turn", text: "root:delta" }
  ]);
  const childAnswer = entries.find((entry) => entry.event === "item" && entry.data?.id === "child-answer")?.data;
  assert.equal(childAnswer?.originThreadId, "child-thread");
  assert.equal(childAnswer?.originTurnId, "child-turn");
});

test("prompt runner wraps plain agent commentary before Luna replaces its headline", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-commentary-headline-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const detail = "我而家會追查 runner callback ordering，確認 commentary headline 點樣寫入 log。";
  const enrichedShort = "追查 commentary headline 寫入次序";

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: {
      id: "commentary-1",
      type: "agentMessage",
      phase: "commentary",
      text: ${JSON.stringify(detail)}
    } } });
    send({ method: "item/completed", params: { item: {
      id: "answer-1",
      type: "agentMessage",
      text: "done"
    } } });
    send({ method: "turn/completed", params: { turn: {
      id: "app-turn-1",
      status: "completed",
      items: [{ id: "answer-1", type: "agentMessage", text: "done" }]
    } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "trace commentary headline events",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      SESSION_COMMENTARY_HEADLINE_PROVIDER: "mock",
      SESSION_COMMENTARY_HEADLINE_MOCK_RESPONSE: JSON.stringify({
        extracts: [{ type: "action", shortMsg: enrichedShort }]
      }),
      SESSION_INSPECTOR_MCP_MODE: "off"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
  assert.equal(exitCode, 0, stderr);

  const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const commentaryEntries = entries.filter((entry) =>
    entry.event === "item" &&
    entry.data?.id === "commentary-1" &&
    entry.data?.eventType === "item.completed"
  );
  assert.equal(commentaryEntries.length, 2);
  assert.equal(commentaryEntries[0].data.comment?.extracts?.[0]?.type, "action");
  assert.notEqual(commentaryEntries[0].data.comment?.extracts?.[0]?.shortMsg, enrichedShort);
  assert.equal(commentaryEntries[1].data.comment?.extracts?.[0]?.shortMsg, enrichedShort);
  assert.equal(commentaryEntries.every((entry) => entry.data.text === detail), true);
  assert.equal(commentaryEntries.every((entry) => entry.data.comment?.detail === detail), true);

  const initialIndex = entries.indexOf(commentaryEntries[0]);
  const enrichedIndex = entries.indexOf(commentaryEntries[1]);
  const resultIndex = entries.findIndex((entry) => entry.event === "result");
  assert.ok(initialIndex >= 0);
  assert.ok(enrichedIndex > initialIndex);
  assert.ok(resultIndex > initialIndex);
});

test("prompt runner lets a final answer resolve an issue raised in commentary", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-final-answer-issue-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const issue = "每個 turn 的累計 token usage 不能直接相加。";

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let isolated = false;
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    isolated = request.params?.ephemeral === true;
    send({ id: request.id, result: { thread: { id: isolated ? "headline-thread" : "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    if (isolated) {
      const input = JSON.parse(request.params.input[0].text);
      const response = input.currentUpdate.includes("發現總數")
        ? {
            extracts: [{ type: "trouble", shortMsg: "發現累計 token 不能逐 turn 相加" }],
            issues: [${JSON.stringify(issue)}],
            solutions: []
          }
        : {
            extracts: [{ type: "answer", shortMsg: "改用最後一個累計 snapshot" }],
            issues: [],
            solutions: [{ issueKey: 1, solution: "改用 thread 的最後一個 cumulative token snapshot，避免重複計入早前 turn。" }]
          };
      send({ id: request.id, result: { turn: { id: "headline-turn" } } });
      setTimeout(() => {
      send({ method: "item/completed", params: { threadId: "headline-thread", item: {
        id: "headline-answer", type: "agentMessage", text: JSON.stringify(response)
      } } });
      send({ method: "turn/completed", params: { threadId: "headline-thread", turn: {
        id: "headline-turn", status: "completed"
      } } });
      }, 200);
      return;
    }
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: {
      id: "commentary-1",
      type: "agentMessage",
      phase: "commentary",
      text: "我發現總數係 cumulative token usage，逐 turn 相加會重複計入。"
    } } });
    send({ method: "item/completed", params: { item: {
      id: "answer-1",
      type: "agentMessage",
      phase: "final_answer",
      text: "我會改用最後一個 thread-cumulative snapshot，所以前面 turn 的用量不會再重複相加。"
    } } });
    send({ method: "turn/completed", params: { turn: {
      id: "app-turn-1",
      status: "completed",
      items: [{ id: "answer-1", type: "agentMessage", phase: "final_answer", text: "done" }]
    } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "calculate token usage",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        OPENAI_API_KEY: "test-key",
        SESSION_COMMENTARY_HEADLINE_PROVIDER: "agent",
        SESSION_INSPECTOR_MCP_MODE: "off"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const finalAnswerEntries = entries.filter((entry) =>
      entry.event === "item" &&
      entry.data?.id === "answer-1" &&
      entry.data?.eventType === "item.completed"
    );
    assert.equal(finalAnswerEntries.length, 2);
    assert.equal(finalAnswerEntries[0].data.comment, undefined);
    assert.deepEqual(finalAnswerEntries[1].data.comment?.solutions, [{
      issueKey: 1,
      solution: "改用 thread 的最後一個 cumulative token snapshot，避免重複計入早前 turn。"
    }]);
    assert.equal(finalAnswerEntries[1].data.comment?.extracts?.[0]?.type, "answer");

    const resultIndex = entries.findIndex((entry) => entry.event === "result");
    assert.ok(resultIndex > entries.indexOf(finalAnswerEntries[0]));
    assert.ok(resultIndex < entries.indexOf(finalAnswerEntries[1]));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner injects an unresolved summariser issue and records a commentary blocker", { timeout: 20_000 }, async (t) => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-issue-injection-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturePath = resolve(root, "injected.json");
  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let isolated = false;
let injections = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize" || request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "thread/start") {
    isolated = request.params?.ephemeral === true;
    send({ id: request.id, result: { thread: { id: isolated ? "headline" : "root" } } });
  }
  if (request.method === "turn/start") {
    if (isolated) {
      const input = JSON.parse(request.params.input[0].text);
      const blocked = input.currentUpdate.includes("BLOCKER");
      const response = { extracts: [], issues: blocked ? [] : ["Deployment credentials missing"], solutions: [],
        blockers: blocked ? [{ issueKey: 1, blocker: "Owner must supply deployment credentials" }] : [] };
      send({ id: request.id, result: { turn: { id: "summary" } } });
      send({ method: "item/completed", params: { threadId: "headline", item: { id: "summary-answer", type: "agentMessage", text: JSON.stringify(response) } } });
      send({ method: "turn/completed", params: { threadId: "headline", turn: { id: "summary", status: "completed" } } });
    } else {
      send({ id: request.id, result: { turn: { id: "active-turn" } } });
      send({ method: "turn/started", params: { threadId: "root", turn: { id: "active-turn" } } });
      send({ method: "item/completed", params: { threadId: "root", turnId: "active-turn", item: { id: "issue", type: "agentMessage", phase: "commentary", text: "Deployment credentials are missing." } } });
    }
  }
  if (request.method === "thread/inject_items") {
    writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({ injections: ++injections, params: request.params }));
    send({ id: request.id, result: {} });
    send({ method: "item/completed", params: { threadId: "root", turnId: "active-turn", item: { id: "blocker", type: "agentMessage", phase: "commentary", text: "BLOCKER: The owner must supply deployment credentials before deployment can proceed." } } });
    setTimeout(() => send({ method: "turn/completed", params: { threadId: "root", turn: { id: "active-turn", status: "completed" } } }), 600);
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({ sessionId: "session", turnId: "turn", message: "Deploy", logPath,
    codexHome: resolve(root, "codex-home"), cwd: projectRoot }), "utf8");
  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot, env: { ...process.env, CODEX_PATH: fakeCodexPath, OPENAI_API_KEY: "test-key",
      SESSION_COMMENTARY_HEADLINE_PROVIDER: "agent", SESSION_INSPECTOR_MCP_MODE: "off" }, stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => child.kill());
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  try {
    assert.equal(await new Promise((done) => child.once("exit", done)), 0, stderr);
    const captured = JSON.parse(readFileSync(capturePath, "utf8"));
    assert.equal(captured.injections, 1);
    assert.equal(captured.params.threadId, "root");
    assert.match(captured.params.items[0].content[0].text, /Deployment credentials missing/);
    const events = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(events.some((event) => event.data?.comment?.blockers?.[0]?.blocker === "Owner must supply deployment credentials"));
    assert.equal(events.some((event) => event.event === "commentary.issues.inject_error"), false);
  } finally {
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
});

test("prompt runner preserves a revoked-refresh-token turn as auth-pending", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-auth-pending-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-auth" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-auth" } } });
    send({ method: "turn/completed", params: { threadId: "thread-auth", turn: {
      id: "app-turn-auth",
      status: "failed",
      error: { message: "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again." }
    } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-auth",
    turnId: "turn-auth",
    message: "go",
    accountId: "account-old",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, CODEX_PATH: fakeCodexPath, SESSION_INSPECTOR_MCP_MODE: "off" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const pending = entries.find((entry) => entry.event === "pending");
    assert.equal(pending?.data?.reason, "auth");
    assert.equal(pending?.data?.needsLogin, true);
    assert.match(pending?.data?.message ?? "", /original prompt is saved/i);
    assert.equal(entries.some((entry) => entry.event === "error"), false);
    assert.equal(entries.at(-1)?.event, "done");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner starts a recovered thread and injects persisted context when resume fails", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-context-recovery-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/resume") send({ id: request.id, error: { message: "No rollout found for thread id thread-old" } });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-recovered" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-recovered" } } });
    send({ method: "item/completed", params: { threadId: "thread-recovered", item: { id: "answer", type: "agentMessage", text: "continued" } } });
    send({ method: "turn/completed", params: { threadId: "thread-recovered", turn: { id: "app-turn-recovered", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-recovery",
    turnId: "turn-retry",
    message: "go",
    threadId: "thread-old",
    recoveryContext: {
      reason: "account_changed",
      sourceThreadId: "thread-old",
      handoff: "[Threadex deterministic session recovery]\\nOriginal objective and completed decisions"
    },
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        CAPTURED_TURN_PATH: capturedTurnPath,
        SESSION_INSPECTOR_MCP_MODE: "off"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const recovery = entries.find((entry) => entry.event === "context_recovery");
    assert.equal(recovery?.data?.sourceThreadId, "thread-old");
    assert.equal(recovery?.data?.threadId, "thread-recovered");
    const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
    assert.match(turn.input[0].text, /Original objective and completed decisions/);
    assert.match(turn.input[0].text, /Current user request:\ngo$/);
    assert.equal(entries.find((entry) => entry.event === "result")?.data?.reply, "continued");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("prompt runner continues in a fresh thread when remote compaction rejects a resumed thread", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-compaction-recovery-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  // The rejected turn's late turn/completed carries no thread ID and lands while
  // the replacement turn is still running; it must not settle that turn.
  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let turns = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/resume") send({ id: request.id, result: { thread: { id: "thread-old" } } });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-fresh" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    turns += 1;
    if (turns === 1) {
      send({ id: request.id, result: { turn: { id: "app-turn-old" } } });
      const error = { message: 'Error running remote compact task: {"detail":"Bad Request"}' };
      send({ method: "error", params: { error, willRetry: false, threadId: "thread-old", turnId: "app-turn-old" } });
      setTimeout(() => send({ method: "turn/completed", params: { turn: { id: "app-turn-old", status: "failed", error } } }), 100);
      return;
    }
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-fresh" } } });
    setTimeout(() => {
      send({ method: "item/completed", params: { threadId: "thread-fresh", item: { id: "answer", type: "agentMessage", text: "continued" } } });
      send({ method: "turn/completed", params: { threadId: "thread-fresh", turn: { id: "app-turn-fresh", status: "completed" } } });
    }, 400);
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);
  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-compaction",
    turnId: "turn-compaction",
    message: "go",
    threadId: "thread-old",
    recoveryContext: {
      reason: "thread_unavailable",
      sourceThreadId: "thread-old",
      handoff: "[Threadex deterministic session recovery]\\nManager objectives and decisions"
    },
    providerHandoff: "[Threadex agent handoff]\\nIntervening turn",
    // Workspace managers carry a Concurrent group without fork or saved worker context.
    collaboration: { groupId: "collab-manager", fork: null, priorContext: "", instructions: "Concurrent manager group" },
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  try {
    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: {
        ...process.env,
        CODEX_PATH: fakeCodexPath,
        CAPTURED_TURN_PATH: capturedTurnPath,
        SESSION_INSPECTOR_MCP_MODE: "off"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, stderr);

    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const recovery = entries.find((entry) => entry.event === "context_recovery");
    assert.equal(recovery?.data?.sourceThreadId, "thread-old");
    assert.equal(recovery?.data?.threadId, "thread-fresh");
    assert.ok(entries.some((entry) => entry.event === "session" && entry.data?.threadId === "thread-fresh"));
    const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
    assert.equal(turn.threadId, "thread-fresh");
    assert.match(turn.input[0].text, /Manager objectives and decisions/);
    assert.doesNotMatch(turn.input[0].text, /Intervening turn/);
    assert.match(turn.input[0].text, /Current user request:\ngo$/);
    assert.equal(entries.find((entry) => entry.event === "result")?.data?.reply, "continued");
    assert.equal(entries.some((entry) => entry.event === "error"), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 5_000, diagnostics: () => string = () => "") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`Timed out waiting for test condition. ${diagnostics()}`.trim());
}

for (const variant of ["ordinary", "worker-direct", "worker-resume", "worker-recovery", "manager-direct", "manager-resume", "manager-event", "manager-recovery", "manager-loop-alert"]) test(variant !== "ordinary"
  ? `workspace manager runner installs role policy for ${variant}`
  : "lightweight runner enables outcome tools without planner mutation or grill gates", async () => {
  const workspaceManagerRole = variant.startsWith("manager-");
  const managerDelegatedTask = variant.startsWith("worker-");
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-todo-language-"));
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturedArgsPath = resolve(root, "captured-args.json");
  const capturedThreadPath = resolve(root, "captured-thread.json");
  const capturedTurnPath = resolve(root, "captured-turn.json");

  writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
writeFileSync(process.env.CAPTURED_ARGS_PATH, JSON.stringify(process.argv.slice(2)));
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/resume" && process.env.FAIL_RESUME === "1") {
    send({ id: request.id, error: { code: -32000, message: "no rollout found for thread id thread-old" } });
    return;
  }
  if (request.method === "thread/start" || request.method === "thread/resume") {
    writeFileSync(process.env.CAPTURED_THREAD_PATH, JSON.stringify({ ...request.params, inspectorEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("THREADEX_") || key === "RUNNER_SERVER_URL")) }));
    send({ id: request.id, result: { thread: { id: "thread-1" } } });
  }
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    writeFileSync(process.env.CAPTURED_TURN_PATH, JSON.stringify(request.params));
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "item/completed", params: { item: { id: "answer-1", type: "agentMessage", text: "完成" } } });
    send({ method: "turn/completed", params: { turn: { id: "app-turn-1", status: "completed" } } });
  }
});
`, "utf8");
  chmodSync(fakeCodexPath, 0o755);

  writeFileSync(jobPath, JSON.stringify({
    sessionId: "session-1",
    turnId: "turn-1",
    message: "請建立 todo plan，todo language 要跟返用戶 prompt",
    lightweightTodo: !workspaceManagerRole,
    workspaceManager: workspaceManagerRole,
    managerDelegatedTask,
    developerInstructions: workspaceManagerRole ? workspaceManagerContext({
      manager: { workspaceId: "workspace-1", sessionId: "session-1", notificationsEnabled: true, created: "now", updated: "now" },
      capturedAt: "2026-09-28T12:00:00Z", totalTasks: 1, runningTasks: 1, pendingTasks: 0, pendingEvents: 0,
      tasks: [{ sessionId: "worker-1", turnId: "worker-turn-1", title: "Active worker", cwd: projectRoot,
        description: "Historical task description", parentSessionId: null, updated: "now", status: "running",
        pendingReason: null, latestRequest: "Previous request", latestResponse: "Previous response",
        requestPrompt: "Full request from dashboard", comments: [{ id: "comment-1", summary: "Old update", detail: "Full commentary", created: "now" }] }]
    }, { workspaceId: "workspace-1", processes: [], approvals: [] }) : undefined,
    globalAgentInstructions: "Preserve the user's preferred language.",
    managerLoopAlert: variant === "manager-loop-alert",
    model: "gpt-6-astra",
    modelReasoningEffort: "high",
    autoModelEnabled: workspaceManagerRole,
    ...(["manager-resume", "manager-event", "manager-recovery", "worker-resume", "worker-recovery"].includes(variant) ? { threadId: "thread-old" } : {}),
    ...(variant.endsWith("-recovery") ? { recoveryContext: {
      reason: "thread_resume_failed", sourceThreadId: "thread-old", handoff: "Existing manager objectives and decisions."
    } } : {}),
    ...(variant === "manager-event" ? { turnId: "manager_activity_test", message: "Workspace activity notification. A task finished." } : {}),
    executionMode: "default",
    approvalPolicy: "on-request",
    logPath,
    codexHome: resolve(root, "codex-home"),
    cwd: projectRoot
  }), "utf8");

  const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      CODEX_PATH: fakeCodexPath,
      CAPTURED_ARGS_PATH: capturedArgsPath,
      CAPTURED_THREAD_PATH: capturedThreadPath,
      CAPTURED_TURN_PATH: capturedTurnPath,
      FAIL_RESUME: variant.endsWith("-recovery") ? "1" : "0"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  await new Promise<void>((resolveExit, rejectExit) => {
    child.once("exit", (code) => code === 0 ? resolveExit() : rejectExit(new Error(`runner exited ${code}: ${stderr}`)));
  });

  const thread = JSON.parse(readFileSync(capturedThreadPath, "utf8"));
  const turn = JSON.parse(readFileSync(capturedTurnPath, "utf8"));
  const config = thread.config.mcp_servers.session_inspector;
  if (["worker-resume", "manager-resume", "manager-event"].includes(variant)) {
    assert.equal(thread.excludeTurns, true, `${variant} must resume without returning full history`);
  }
  const worktreeReviewGuidance = /THREADEX_WORKTREE_(?:REVIEW|REASON)|HOW TO SKIP|Threadex automatically installs Git pre-commit\/pre-push hooks/;
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, worktreeReviewGuidance);
  assert.doesNotMatch(thread.developerInstructions, worktreeReviewGuidance);
  // Global instructions travel with thread start/resume only, never as a per-turn copy.
  assert.match(thread.developerInstructions, /Preserve the user's preferred language/, `${variant} thread scope`);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Preserve the user's preferred language/, `${variant} turn scope`);
  assert.equal(thread.developerInstructions.includes(MANAGER_REPLY_LANGUAGE_INSTRUCTIONS), workspaceManagerRole || managerDelegatedTask);
  if (managerDelegatedTask) assert.equal(thread.threadId, variant === "worker-resume" ? "thread-old" : undefined);
  if (workspaceManagerRole) {
    assert.equal(thread.threadId, ["manager-resume", "manager-event"].includes(variant) ? "thread-old" : undefined);
    assert.equal(thread.developerInstructions, `${WORKSPACE_MANAGER_INSTRUCTIONS}\n\nUser's global agent instructions (apply across Threadex workspaces):\nPreserve the user's preferred language.`, `${variant} must install the current policy at thread scope`);
    assert.match(thread.developerInstructions, /Threadex commands use the CLI/);
    assert.match(thread.developerInstructions, /sandbox_permissions=require_escalated/);
    assert.match(thread.developerInstructions, /Do not use npm run/);
    assert.ok(!turn.additionalContext.threadexTurn.value.includes("Threadex commands use the CLI"));
    assert.equal(thread.developerInstructions.split(WORKSPACE_MANAGER_ROUTING_INSTRUCTIONS).length - 1, 1);
    assert.ok(!turn.additionalContext.threadexTurn.value.includes(WORKSPACE_MANAGER_ROUTING_INSTRUCTIONS));
    assert.match(turn.additionalContext.threadexTurn.value, /worker-turn-1/);
    assert.match(turn.additionalContext.threadexTurn.value, /2026-09-28T12:00:00Z/);
    assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Preserve the user's preferred language/);
    assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Historical task description|Previous request|Previous response|Full request from dashboard|Full commentary/);
    assert.equal(thread.inspectorEnv.THREADEX_WORKSPACE_MANAGER, "1");
    assert.equal(thread.inspectorEnv.THREADEX_CONTINUITY_ONLY, "0");
    assert.equal(thread.inspectorEnv.THREADEX_AUTO_MODEL, "0");
    assert.equal(thread.model, variant === "manager-loop-alert" ? "gpt-6-astra" : "gpt-6-luna");
    assert.equal(turn.model, variant === "manager-loop-alert" ? "gpt-6-astra" : "gpt-6-luna");
    assert.equal(turn.effort, variant === "manager-loop-alert" ? "low" : "max");
    assert.equal(thread.sandbox, "read-only");
    assert.equal(turn.sandboxPolicy.type, "readOnly");
    assert.equal(thread.config.features.shell_tool, true);
    assert.equal(thread.config.features.multi_agent, false);
    assert.match(thread.developerInstructions, /workspace Manager/);
    assert.match(thread.developerInstructions, /Use session history as memory/);
    assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /MUST use these tools instead of update_plan/);
    return;
  }
  assert.equal(thread.inspectorEnv.THREADEX_LIGHTWEIGHT_TODO, "1");
  assert.doesNotMatch(thread.developerInstructions, /Workspace manager task routing policy/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /Workspace manager task routing policy/);
  assert.equal(turn.model, "gpt-6-astra");
  assert.equal(turn.effort, "high");
  assert.equal(thread.inspectorEnv.THREADEX_TODO_AGENT_ROLE, "default");
  assert.equal(thread.inspectorEnv.THREADEX_CONTINUITY_ONLY, "0");
  assert.equal(config.enabled, false);
  assert.match(turn.additionalContext.threadexTurn.value, /Lightweight Todo harness is active/);
  assert.doesNotMatch(turn.additionalContext.threadexTurn.value, /MUST conduct exactly one|Create the Todo CLI plan and execute it in a later turn/);
  assert.notEqual(turn.sandboxPolicy?.type, "readOnly");
});

test("prompt runner keeps a long context compaction alive until it completes", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "prompt-runner-compaction-"));
  const spawnShimPath = resolve(root, "spawn-shim.mjs");
  const fakeCodexPath = resolve(root, "fake-codex.mjs");
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  try {
    writeFileSync(spawnShimPath, `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const originalSpawn = childProcess.spawn;
childProcess.spawn = function (command, args, options) {
  return command === process.env.CODEX_PATH
    ? originalSpawn(process.execPath, [command, ...args], options)
    : originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`, "utf8");
    writeFileSync(fakeCodexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize") send({ id: request.id, result: {} });
  if (request.method === "thread/start") send({ id: request.id, result: { thread: { id: "thread-1" } } });
  if (request.method === "thread/goal/clear") send({ id: request.id, result: {} });
  if (request.method === "turn/start") {
    send({ id: request.id, result: { turn: { id: "app-turn-1" } } });
    send({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { last: { inputTokens: 120000, outputTokens: 0, totalTokens: 120000 } } } });
    send({ method: "item/started", params: { threadId: "thread-1", item: { id: "compact-1", type: "contextCompaction" } } });
    setTimeout(() => {
      send({ method: "item/completed", params: { threadId: "thread-1", item: { id: "compact-1", type: "contextCompaction" } } });
      send({ method: "thread/tokenUsage/updated", params: { threadId: "thread-1", tokenUsage: { last: { inputTokens: 18000, outputTokens: 0, totalTokens: 18000 } } } });
      send({ method: "item/completed", params: { threadId: "thread-1", item: { id: "answer-1", type: "agentMessage", text: "done" } } });
      send({ method: "turn/completed", params: { threadId: "thread-1", turn: { id: "app-turn-1", status: "completed" } } });
    }, 1300);
  }
});
`, "utf8");
    chmodSync(fakeCodexPath, 0o755);
    writeFileSync(jobPath, JSON.stringify({
      sessionId: "session-1",
      turnId: "turn-1",
      message: "continue",
      logPath,
      codexHome: resolve(root, "codex-home"),
      cwd: projectRoot
    }), "utf8");

    const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(spawnShimPath).href, runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, CODEX_PATH: fakeCodexPath, RUNNER_COMPACTION_HEARTBEAT_MS: "1000" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, `${stderr}\n${existsSync(logPath) ? readFileSync(logPath, "utf8") : ""}`);
    const entries = readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const heartbeatIndex = entries.findIndex((entry) => entry.event === "runner.compaction_heartbeat");
    const completedIndex = entries.findIndex((entry) => entry.event === "item" && entry.data?.itemType === "context_compaction" && entry.data?.eventType === "item.completed");
    assert.ok(heartbeatIndex > 0, "compaction should refresh runner liveness");
    assert.ok(completedIndex > heartbeatIndex, "heartbeat should stop when compaction completes");
    const compactedItems = entries.filter((entry) => entry.event === "item" && entry.data?.itemType === "context_compaction");
    assert.equal(compactedItems.at(-1)?.data?.beforeTokens, 120000);
    assert.equal(compactedItems.at(-1)?.data?.afterTokens, 18000);
    assert.equal(entries.slice(completedIndex + 1).some((entry) => entry.event === "runner.compaction_heartbeat"), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("AGY runner injects stage-level AGY_PROGRESS_INSTRUCTIONS without altering Claude or Codex", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "threadex-agy-progress-prompt-"));
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturePath = resolve(root, "session-new.json");
  const fakeAgyPath = resolve(root, "fake-agy.mjs");
  try {
    writeFileSync(fakeAgyPath, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
  else if (req.method === "session/new") {
    writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(req.params), "utf8");
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        sessionId: "agy-sess-progress",
        models: { availableModels: [{ modelId: "gemini-4-neon-medium" }], currentModelId: "gemini-4-neon-medium" },
        modes: { currentModeId: "default" }
      }
    });
  } else if (req.method === "session/set_model" || req.method === "session/set_mode") {
    send({ jsonrpc: "2.0", id: req.id, result: {} });
  } else if (req.method === "session/prompt") {
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "agy-sess-progress", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
    send({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 12 } } });
  }
});
`, "utf8");
    chmodSync(fakeAgyPath, 0o755);
    writeFileSync(jobPath, JSON.stringify({
      sessionId: "session-agy-progress",
      turnId: "turn-agy-progress",
      model: "gemini-4-neon",
      modelReasoningEffort: "medium",
      message: "inspect code",
      logPath,
      cwd: projectRoot
    }), "utf8");

    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, THREADEX_AGY_PATH: fakeAgyPath, SESSION_COMMENTARY_HEADLINE_PROVIDER: "off" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, `${stderr}\n${existsSync(logPath) ? readFileSync(logPath, "utf8") : ""}`);

    const sessionNewParams = JSON.parse(readFileSync(capturePath, "utf8")) as {
      _meta?: { antigravity?: { systemPrompt?: { append?: string } } };
    };
    const appended = sessionNewParams._meta?.antigravity?.systemPrompt?.append ?? "";
    assert.ok(appended.includes(AGY_PROGRESS_INSTRUCTIONS), "AGY turn should receive AGY_PROGRESS_INSTRUCTIONS");
    assert.ok(!appended.includes("before each group of tool calls"), "AGY turn should not receive CLAUDE_PROGRESS_INSTRUCTIONS");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("Kiro runner prepends KIRO_PROGRESS_INSTRUCTIONS to the first prompt instead of AGY stage-level guidance", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "threadex-kiro-progress-prompt-"));
  const jobPath = resolve(root, "job.json");
  const logPath = resolve(root, "runner.ndjson");
  const capturePath = resolve(root, "session-prompt.json");
  const fakeKiroPath = resolve(root, "fake-kiro.mjs");
  try {
    writeFileSync(fakeKiroPath, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") send({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
  else if (req.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        sessionId: "kiro-sess-progress",
        models: { availableModels: [{ modelId: "claude-opus-5.5" }], currentModelId: "auto" },
        modes: { currentModeId: "kiro_default" }
      }
    });
  } else if (req.method === "session/prompt") {
    writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(req.params), "utf8");
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "kiro-sess-progress", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
    send({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } });
  } else if (req.id !== undefined) {
    send({ jsonrpc: "2.0", id: req.id, result: {} });
  }
});
`, "utf8");
    chmodSync(fakeKiroPath, 0o755);
    writeFileSync(jobPath, JSON.stringify({
      sessionId: "session-kiro-progress",
      turnId: "turn-kiro-progress",
      model: "kiro-claude-opus-5.5",
      message: "inspect code",
      logPath,
      cwd: projectRoot
    }), "utf8");

    const child = spawn(process.execPath, ["--import", "tsx", runnerPath, jobPath], {
      cwd: projectRoot,
      env: { ...process.env, THREADEX_KIRO_PATH: fakeKiroPath, SESSION_COMMENTARY_HEADLINE_PROVIDER: "off" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const exitCode = await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit));
    assert.equal(exitCode, 0, `${stderr}\n${existsSync(logPath) ? readFileSync(logPath, "utf8") : ""}`);

    const promptParams = JSON.parse(readFileSync(capturePath, "utf8")) as { prompt?: Array<{ type: string; text?: string }> };
    const preamble = promptParams.prompt?.[0]?.text ?? "";
    assert.match(preamble, /^Operating instructions for this session:\n/);
    assert.ok(preamble.includes(KIRO_PROGRESS_INSTRUCTIONS), "Kiro turn should receive KIRO_PROGRESS_INSTRUCTIONS");
    assert.ok(!preamble.includes(AGY_PROGRESS_INSTRUCTIONS), "Kiro turn should not receive AGY_PROGRESS_INSTRUCTIONS");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
