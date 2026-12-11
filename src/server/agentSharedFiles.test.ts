import assert from "node:assert/strict";
import test from "node:test";
import { agentResponseLinksToFile } from "./agentSharedFiles";

const sharedVideoPath = "/Users/example/Movies/ABC - Two taps, one receipt.mp4";

test("recognizes local files shared through Markdown links, images and citations", () => {
  assert.equal(agentResponseLinksToFile(`**[Play](<${sharedVideoPath}>)**`, sharedVideoPath), true);
  const imagePath = "/Users/example/Photos/ABC draft.png";
  assert.equal(agentResponseLinksToFile(`![Draft][preview]\n\n[preview]: ${encodeURI(imagePath)}`, imagePath), true);
  const documentPath = "/Users/example/Notes/draft.md";
  assert.equal(agentResponseLinksToFile(`:codex-file-citation{path=${JSON.stringify(`${documentPath}:8`)}}`, documentPath), true);
});

test("requires a rendered local-file link to the exact requested path", () => {
  const link = `[Play](<${sharedVideoPath}>)`;
  assert.equal(agentResponseLinksToFile(link, `${sharedVideoPath}.bak`), false);
  assert.equal(agentResponseLinksToFile(`\`\`\`md\n${link}\n\`\`\``, sharedVideoPath), false);
  assert.equal(agentResponseLinksToFile(`[unused]: <${sharedVideoPath}>`, sharedVideoPath), false);
  assert.equal(agentResponseLinksToFile(`The video is at ${sharedVideoPath}`, sharedVideoPath), false);
  assert.equal(agentResponseLinksToFile(`[Play](/api/workspaces/file?path=${encodeURIComponent(sharedVideoPath)})`, sharedVideoPath), false);
});
