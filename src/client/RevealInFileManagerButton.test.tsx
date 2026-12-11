import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RevealInFileManagerButton, fileManagerName, isLocalBrowserBridgeLoopbackPage, localBrowserBridgeLoopbackPageAttribute
} from "./RevealInFileManagerButton";

function fakeRoot(attributeValue: string | null) {
  return { getAttribute: (name: string) => (name === localBrowserBridgeLoopbackPageAttribute ? attributeValue : null) } as unknown as Element;
}

test("the reveal button is offered only when the Browser Bridge marks a loopback page", () => {
  assert.equal(isLocalBrowserBridgeLoopbackPage(fakeRoot("1")), true);
  assert.equal(isLocalBrowserBridgeLoopbackPage(fakeRoot(null)), false);
  assert.equal(isLocalBrowserBridgeLoopbackPage(fakeRoot("0")), false);
});

test("the reveal button renders nothing without the extension signal", () => {
  const html = renderToStaticMarkup(React.createElement(RevealInFileManagerButton, { sessionId: "tx_1", path: "artifacts/model.md" }));
  assert.equal(html, "");
});

test("the reveal button names the platform file manager", () => {
  assert.equal(fileManagerName("macOS"), "Finder");
  assert.equal(fileManagerName("MacIntel"), "Finder");
  assert.equal(fileManagerName("Windows"), "Explorer");
  assert.equal(fileManagerName("Win32"), "Explorer");
  assert.equal(fileManagerName("Linux x86_64"), "file manager");
});
