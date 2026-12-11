import type { Root } from "mdast";
import { isHtmlFilePath } from "./markdownUrls";

export function remarkVisualize() {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    for (const node of tree.children) {
      if (node.type !== "paragraph") continue;
      const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
      const match = /^visualize([^\r\n]+)$/.exec(raw);
      if (!match) continue;

      try {
        const payload: unknown = JSON.parse(match[1]);
        if (!payload || typeof payload !== "object" || !("path" in payload)) continue;
        const { path } = payload;
        if (typeof path !== "string" || !/^(?:\/(?!\/)|[a-z]:[\\/])/i.test(path) || !isHtmlFilePath(path) || /[\u0000-\u001f]/.test(path)) continue;

        const title = "title" in payload && typeof payload.title === "string" && payload.title.trim()
          ? payload.title.trim()
          : "Visualization";
        node.children = [];
        node.data = { hName: "div", hProperties: {
          dataVisualizePath: path,
          dataVisualizeTitle: title,
          dataVisualizeMode: "mode" in payload && payload.mode === "wide" ? "wide" : "regular"
        } };
      } catch {
        // Incomplete and invalid references stay visible as text.
      }
    }
  };
}
