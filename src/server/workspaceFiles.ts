import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const runGit = promisify(execFile);

export async function readReviewedFile(repositoryRoot: string, revision: string, file: string) {
  if (!/^[a-f\d]{7,40}$/i.test(revision) || !existsSync(join(repositoryRoot, ".git"))) {
    throw new Error("The reviewed revision is unavailable in this local repository.");
  }
  const { stdout } = await runGit("git", ["--no-lazy-fetch", "cat-file", "blob", `${revision}^{commit}:${file}`], {
    cwd: repositoryRoot, maxBuffer: 8 * 1024 * 1024, timeout: 5000, encoding: "utf8"
  });
  return stdout;
}

export function reviewRepositoryRoot(cwd: string, repository: string, file: string) {
  if (!/^[\w-][\w.-]*$/.test(repository) || isAbsolute(file) || file.includes(":") ||
      file.split(/[\\/]/).some(segment => segment === "..")) return null;
  return basename(cwd) === repository ? cwd : join(cwd, repository);
}

const SAFE_INLINE_IMAGE_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".png",
  ".webp"
]);

export function resolveWorkspaceFilePath(workspaceCwd: string, requestedPath: string, additionalRoots: string[] = []) {
  const workspaceRoot = resolve(workspaceCwd);
  const normalizedPath = process.platform === "win32" ? requestedPath.replace(/^\/([a-zA-Z]:[\\/])/, "$1") : requestedPath;
  const filePath = resolve(workspaceRoot, normalizedPath);
  const allowedRoots = [workspaceRoot, ...additionalRoots.map((root) => resolve(root))];
  if (isInsideAnyRoot(filePath, allowedRoots)) return filePath;
  // Agents often cite aliases of an allowed root, such as macOS /tmp for the
  // /private/tmp runner root. Accept them only when the existing file's
  // canonical location is inside a canonical allowed root.
  const canonicalFilePath = canonicalExistingPath(filePath);
  if (!canonicalFilePath) return null;
  const canonicalRoots = allowedRoots.map((root) => canonicalExistingPath(root) ?? root);
  return isInsideAnyRoot(canonicalFilePath, canonicalRoots) ? canonicalFilePath : null;
}

function isInsideAnyRoot(filePath: string, roots: string[]) {
  return roots.some((root) => filePath === root || filePath.startsWith(`${root}${sep}`));
}

function canonicalExistingPath(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function canInlineWorkspaceFile(filePath: string) {
  return SAFE_INLINE_IMAGE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

export async function resolveCodexGeneratedImagePath(
  codexHome: string,
  requestedPath: string,
  sessionOwnsThread: (threadId: string) => boolean | Promise<boolean>
) {
  if (!isAbsolute(requestedPath) || !canInlineWorkspaceFile(requestedPath)) return null;

  const imageRoot = resolve(codexHome, "generated_images");
  const imageParts = relative(imageRoot, requestedPath).split(sep);
  const [threadId, imageName] = imageParts;
  if (imageParts.length !== 2 || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(threadId)) return null;

  const canonicalHome = canonicalExistingPath(codexHome);
  const canonicalImage = canonicalExistingPath(requestedPath);
  if (!canonicalHome || canonicalImage !== join(canonicalHome, "generated_images", threadId, imageName)) return null;

  return await sessionOwnsThread(threadId) ? canonicalImage : null;
}
