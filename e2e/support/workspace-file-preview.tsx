import { createRoot } from "react-dom/client";
import { MarkdownContent } from "../../src/client/MarkdownContent";
import "../../src/client/styles/app-08.css";

const filePath = new URLSearchParams(location.search).get("path") ?? "/tmp/Example video.MP4";
const markdown = `[Example video](${encodeURI(filePath)})`;

createRoot(document.getElementById("root")!).render(<MarkdownContent>{markdown}</MarkdownContent>);
