import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { canInlineWorkspaceFile, resolveCodexGeneratedImagePath, resolveWorkspaceFilePath } from "./workspaceFiles";

test("resolves relative and absolute files only within a workspace", () => {
  const root = "/Volumes/dev/tools/session-manager";
  assert.equal(resolveWorkspaceFilePath(root, "src/client/main.tsx"), `${root}/src/client/main.tsx`);
  assert.equal(resolveWorkspaceFilePath(root, `${root}/image.png`), `${root}/image.png`);
  assert.equal(resolveWorkspaceFilePath(root, "/Volumes/dev/elsewhere/secret.txt"), null);
  assert.equal(resolveWorkspaceFilePath(root, "../secret.txt"), null);
});

test("allows absolute files inside explicitly configured temporary roots", () => {
  const root = "/Volumes/dev/tools/session-manager";
  assert.equal(
    resolveWorkspaceFilePath(root, "/private/tmp/structured-comment-compact-ui.png", ["/private/tmp"]),
    "/private/tmp/structured-comment-compact-ui.png"
  );
  assert.equal(
    resolveWorkspaceFilePath(root, "/private/elsewhere/secret.png", ["/private/tmp"]),
    null
  );
});

test("allows symlinked aliases of a temporary root, such as macOS /tmp", () => {
  const fixtureDirectory = realpathSync(mkdtempSync(join(tmpdir(), "threadex-workspace-files-")));
  try {
    const runnerTemporaryRoot = join(fixtureDirectory, "private-tmp");
    const outsideDirectory = join(fixtureDirectory, "outside");
    mkdirSync(join(runnerTemporaryRoot, "shots"), { recursive: true });
    mkdirSync(outsideDirectory);
    writeFileSync(join(runnerTemporaryRoot, "shots", "agent-screenshot.png"), "");
    writeFileSync(join(outsideDirectory, "secret.png"), "");
    const aliasRoot = join(fixtureDirectory, "tmp");
    const outsideAlias = join(fixtureDirectory, "outside-alias");
    symlinkSync(runnerTemporaryRoot, aliasRoot);
    symlinkSync(outsideDirectory, outsideAlias);

    const workspaceRoot = "/Volumes/dev/tools/session-manager";
    assert.equal(
      resolveWorkspaceFilePath(workspaceRoot, join(aliasRoot, "shots", "agent-screenshot.png"), [runnerTemporaryRoot]),
      join(runnerTemporaryRoot, "shots", "agent-screenshot.png")
    );
    assert.equal(resolveWorkspaceFilePath(workspaceRoot, join(outsideAlias, "secret.png"), [runnerTemporaryRoot]), null);
    assert.equal(resolveWorkspaceFilePath(workspaceRoot, join(aliasRoot, "shots", "missing.png"), [runnerTemporaryRoot]), null);
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
});

test("only allows passive raster formats to render inline", () => {
  assert.equal(canInlineWorkspaceFile("concept.PNG"), true);
  assert.equal(canInlineWorkspaceFile("concept.webp"), true);
  assert.equal(canInlineWorkspaceFile("active.svg"), false);
  assert.equal(canInlineWorkspaceFile("active.html"), false);
});

test("resolves generated raster images only from the requested workspace home and session thread", async (context) => {
  const fixtureDirectory = realpathSync(mkdtempSync(join(tmpdir(), "threadex-generated-images-")));
  context.after(() => rmSync(fixtureDirectory, { recursive: true, force: true }));
  const codexHome = join(fixtureDirectory, "codex-home");
  const nativeThreadId = "01a2094e-b53c-7850-9155-fa69d2b8218a";
  const imageDirectory = join(codexHome, "generated_images", nativeThreadId);
  mkdirSync(imageDirectory, { recursive: true });
  const generatedImage = join(imageDirectory, "exec-image.png");
  const nonImage = join(imageDirectory, "private.txt");
  const outsideImage = join(fixtureDirectory, "private.png");
  const symlinkedImage = join(imageDirectory, "symlink.png");
  writeFileSync(generatedImage, "");
  writeFileSync(nonImage, "");
  writeFileSync(outsideImage, "");
  symlinkSync(outsideImage, symlinkedImage);

  const ownsThread = async (threadId: string) => threadId === nativeThreadId;
  assert.equal(await resolveCodexGeneratedImagePath(codexHome, generatedImage, ownsThread), generatedImage);
  assert.equal(await resolveCodexGeneratedImagePath(codexHome, generatedImage, () => false), null);
  assert.equal(await resolveCodexGeneratedImagePath(join(fixtureDirectory, "another-home"), generatedImage, ownsThread), null);
  assert.equal(await resolveCodexGeneratedImagePath(codexHome, nonImage, ownsThread), null);
  assert.equal(await resolveCodexGeneratedImagePath(codexHome, symlinkedImage, ownsThread), null);
  assert.equal(await resolveCodexGeneratedImagePath(codexHome, join(imageDirectory, "missing.png"), ownsThread), null);
});
