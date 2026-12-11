/** Locations in older reports are strings, including repo#PR:path:line-range citations. */
export function parseReviewLocation(location: string, target: string) {
  const value = location.trim().replace(/^`([^`]+)`$/, "$1");
  const qualified = /^([\w.-]+)(?:#(\d+))?:(?![\\/])(.+)$/.exec(value);
  const file = qualified?.[3] ?? value;
  const suffix = /:(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)$/.exec(file);
  const path = suffix ? file.slice(0, suffix.index) : file;
  if (!path || /[\r\n]/.test(path) || /:\/\//.test(path) ||
      (!/[\\/]/.test(path) && !/^[\w.-]+\.[\w-]+$/.test(path) && !qualified && !suffix)) return null;
  if (qualified && (!/^[\w-][\w.-]*$/.test(qualified[1]) || path.split(/[\\/]/).includes(".."))) return null;
  const ranges = suffix ? suffix[1].split(/,\s*/).map(range => {
    const [start, end = start] = range.split("-").map(Number);
    return { start, end, label: range };
  }) : [];
  if (ranges.some(({ start, end }) => !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start)) return null;
  const repository = qualified?.[1];
  const pull = qualified?.[2];
  let revision: string | undefined;
  if (pull) {
    for (const match of target.matchAll(/https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)\)?\s+at\s+`?([a-f\d]{7,40})\b/gi)) {
      if (match[1].toLowerCase() === repository?.toLowerCase() && match[2] === pull) {
        revision = match[3];
        break;
      }
    }
  }
  return { path, repository, revision, ranges, label: suffix ? value.slice(0, value.length - suffix[0].length) : value };
}
