import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileManagerRevealCommand, resolveFileManagerRevealTarget } from "./revealInFileManager";

function projectFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "threadex-reveal-")));
  const project = join(base, "project");
  const outside = join(base, "outside");
  mkdirSync(join(project, "artifacts"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(project, "artifacts", "model.md"), "# model\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  return { base, project, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

test("reveals an existing relative or absolute file inside the session project", () => {
  const fixture = projectFixture();
  try {
    const expected = join(fixture.project, "artifacts", "model.md");
    assert.deepEqual(resolveFileManagerRevealTarget(fixture.project, "artifacts/model.md"), { path: expected, openedParentFolder: false });
    assert.deepEqual(resolveFileManagerRevealTarget(fixture.project, expected), { path: expected, openedParentFolder: false });
  } finally {
    fixture.cleanup();
  }
});

test("rejects paths that escape the project with .. or an absolute path", () => {
  const fixture = projectFixture();
  try {
    assert.equal(resolveFileManagerRevealTarget(fixture.project, "../outside/secret.txt"), null);
    assert.equal(resolveFileManagerRevealTarget(fixture.project, join(fixture.outside, "secret.txt")), null);
    assert.equal(resolveFileManagerRevealTarget(fixture.project, ""), null);
  } finally {
    fixture.cleanup();
  }
});

test("rejects a symlink inside the project that points outside it", () => {
  const fixture = projectFixture();
  try {
    symlinkSync(join(fixture.outside, "secret.txt"), join(fixture.project, "linked-secret.txt"));
    symlinkSync(fixture.outside, join(fixture.project, "linked-folder"));
    assert.equal(resolveFileManagerRevealTarget(fixture.project, "linked-secret.txt"), null);
    assert.equal(resolveFileManagerRevealTarget(fixture.project, "linked-folder/secret.txt"), null);
    // A deleted file under the escaping link must not fall back to the outside folder either.
    assert.equal(resolveFileManagerRevealTarget(fixture.project, "linked-folder/deleted.txt"), null);
  } finally {
    fixture.cleanup();
  }
});

test("opens the nearest existing project folder for a deleted file", () => {
  const fixture = projectFixture();
  try {
    assert.deepEqual(resolveFileManagerRevealTarget(fixture.project, "artifacts/gone/deleted.md"), {
      path: join(fixture.project, "artifacts"),
      openedParentFolder: true
    });
  } finally {
    fixture.cleanup();
  }
});

test("rejects every path when the session project itself no longer exists", () => {
  const fixture = projectFixture();
  try {
    assert.equal(resolveFileManagerRevealTarget(join(fixture.base, "missing-project"), "artifacts/model.md"), null);
  } finally {
    fixture.cleanup();
  }
});

test("builds platform file manager commands without a shell", () => {
  const file = { path: "/p/artifacts/model.md", openedParentFolder: false };
  const folder = { path: "/p/artifacts", openedParentFolder: true };
  assert.deepEqual(fileManagerRevealCommand("darwin", file), { command: "open", args: ["-R", "/p/artifacts/model.md"] });
  assert.deepEqual(fileManagerRevealCommand("darwin", folder), { command: "open", args: ["/p/artifacts"] });
  assert.deepEqual(fileManagerRevealCommand("win32", { path: "C:\\p\\a b.md", openedParentFolder: false }), { command: "explorer.exe", args: ["/select,C:\\p\\a b.md"] });
  assert.deepEqual(fileManagerRevealCommand("win32", { path: "C:\\p", openedParentFolder: true }), { command: "explorer.exe", args: ["C:\\p"] });
  assert.deepEqual(fileManagerRevealCommand("linux", file), { command: "xdg-open", args: ["/p/artifacts"] });
  assert.deepEqual(fileManagerRevealCommand("linux", folder), { command: "xdg-open", args: ["/p/artifacts"] });
});
