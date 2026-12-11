import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkCodexFileCitation } from "../client/codexFollowup";
import { transformMarkdownUrl, workspaceFileReferenceFromUrl } from "../client/markdownUrls";

const agentMarkdown = unified().use(remarkParse).use(remarkGfm).use(remarkCodexFileCitation);

export function agentResponseLinksToFile(markdown: string, requestedPath: string): boolean {
  const root = agentMarkdown.runSync(agentMarkdown.parse(markdown), markdown) as Root;
  const definitions = new Map<string, string>();
  function collectDefinitions(node: Root | RootContent) {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if ("children" in node) node.children.forEach(collectDefinitions);
  }
  collectDefinitions(root);

  function matchesFileLink(node: RootContent): boolean {
    const url = node.type === "link" || node.type === "image" ? node.url
      : node.type === "linkReference" || node.type === "imageReference" ? definitions.get(node.identifier)
      : node.type === "paragraph" && node.data?.hName === "a" ? node.data.hProperties?.href : undefined;
    if (typeof url === "string") {
      const transformedUrl = transformMarkdownUrl(url);
      if (transformedUrl !== url && workspaceFileReferenceFromUrl(transformedUrl)?.path === requestedPath) return true;
    }
    return "children" in node && node.children.some(matchesFileLink);
  }

  return root.children.some(matchesFileLink);
}
