import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";

test("an MP4 uses inline video controls and keeps downloading the original bytes after a playback error", async ({ page }, testInfo) => {
  const filePath = testInfo.outputPath("Example video.MP4").replaceAll("\\", "/");
  const originalBytes = Buffer.from([0x00, 0xff, 0x80, 0x0a]);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, originalBytes);

  const workspaceId = "e2e-background";
  const sessionId = "e2e-background-session";
  const playbackResponseReady = Promise.withResolvers<void>();
  const textPreviewRequests: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/workspaces/file-preview") textPreviewRequests.push(request.url());
  });
  await page.route(url => url.pathname === "/api/workspaces/file" && !url.searchParams.has("download"), async route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("path")).toBe(filePath);
    expect(params.get("sessionId")).toBe(sessionId);
    expect(params.get("workspaceId")).toBe(workspaceId);
    await playbackResponseReady.promise;
    await route.fulfill({ status: 404 });
  });

  const query = new URLSearchParams({ workspaceId, sessionId, path: filePath });
  await page.goto(`/e2e/support/workspace-file-preview.html?${query}`);
  await page.getByRole("link", { name: "Example video" }).click();
  const dialog = page.getByRole("dialog", { name: "File preview for Example video.MP4" });
  await expect(dialog).toBeVisible();
  const video = dialog.locator("video");
  try {
    await expect(video).toHaveJSProperty("controls", true);
    await expect(video).toHaveJSProperty("autoplay", false);
  } finally {
    playbackResponseReady.resolve();
  }
  await expect(dialog.getByRole("status")).toHaveText("This video couldn’t be played. You can still download the file.");

  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download Example video.MP4" }).click();
  const download = await downloadPromise;
  expect(new URL(download.url()).searchParams.get("download")).toBe("1");
  expect(download.suggestedFilename()).toBe("Example video.MP4");
  const downloadResponse = await page.request.get(download.url());
  expect(downloadResponse.ok()).toBe(true);
  expect(downloadResponse.headers()["content-disposition"]).toBe('attachment; filename="Example video.MP4"');
  expect(await downloadResponse.body()).toEqual(originalBytes);
  expect(textPreviewRequests).toEqual([]);
});
