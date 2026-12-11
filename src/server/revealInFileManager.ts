import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { resolveWorkspaceFilePath } from "./workspaceFiles";

export type FileManagerRevealTarget = {
  /** Canonical path that exists on disk and stays inside the session project. */
  path: string;
  /** True when the requested file is gone and its nearest existing folder is opened instead. */
  openedParentFolder: boolean;
};

export type FileManagerRevealCommand = { command: string; args: string[] };

/**
 * Resolves a turn file-change path for "reveal in Finder/Explorer". Both the
 * requested path and every symlink along it must resolve inside the session
 * project, so the endpoint cannot be used to open arbitrary locations.
 */
export function resolveFileManagerRevealTarget(sessionCwd: string, requestedPath: string): FileManagerRevealTarget | null {
  if (!requestedPath.trim() || requestedPath.includes("\0")) return null;
  const lexicalPath = resolveWorkspaceFilePath(sessionCwd, requestedPath.trim());
  if (!lexicalPath) return null;
  const canonicalRoot = canonicalExistingPath(resolve(sessionCwd));
  if (!canonicalRoot) return null;

  let candidatePath = lexicalPath;
  let openedParentFolder = false;
  while (!existsSync(candidatePath)) {
    const parentPath = dirname(candidatePath);
    if (parentPath === candidatePath) return null;
    candidatePath = parentPath;
    openedParentFolder = true;
  }
  const canonicalPath = canonicalExistingPath(candidatePath);
  if (!canonicalPath || !isInsideRoot(canonicalPath, canonicalRoot)) return null;
  return { path: canonicalPath, openedParentFolder };
}

export function fileManagerRevealCommand(platform: NodeJS.Platform, target: FileManagerRevealTarget): FileManagerRevealCommand {
  if (platform === "darwin") {
    return target.openedParentFolder ? { command: "open", args: [target.path] } : { command: "open", args: ["-R", target.path] };
  }
  if (platform === "win32") {
    return target.openedParentFolder ? { command: "explorer.exe", args: [target.path] } : { command: "explorer.exe", args: [`/select,${target.path}`] };
  }
  // Linux file managers have no portable "select this file" flag; open its folder.
  return { command: "xdg-open", args: [target.openedParentFolder ? target.path : dirname(target.path)] };
}

/** Launches the file manager without a shell and resolves once the process has started. */
export function launchFileManagerReveal(revealCommand: FileManagerRevealCommand): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(revealCommand.command, revealCommand.args, { detached: true, stdio: "ignore", shell: false });
    child.once("error", rejectPromise);
    child.once("spawn", () => {
      child.unref();
      resolvePromise();
    });
  });
}

function isInsideRoot(path: string, root: string) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function canonicalExistingPath(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
