import { createRoot } from "react-dom/client";
import { MarkdownContent } from "../../src/client/MarkdownContent";
import "../../src/client/styles/app-04.css";
import "../../src/client/styles/app-05.css";
import "../../src/client/styles/app-11.css";
import "../../src/client/ActorRoomPanel.css";

const text = `| Review 講嘅問題 | 係咪舊患？ |
| --- | --- |
| Support 瀏覽列表會 401 | 舊接法，今次改 backend 先唔相容。Long mixed English and 中文 sentence should wrap inside the cell. [Long link](https://example.com/${"longsegment".repeat(30)}) |

| One | Two | Three | Four | Five | Six | Seven | Eight | Nine | Ten | Eleven | Twelve |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 字 | 字 | 字 | 字 | 字 | 字 | 字 | 字 | 字 | 字 | 字 | 字 |`;

createRoot(document.getElementById("root")!).render(<>
  {["session", "embedded", "side", "actor"].map(view => <div key={view} data-view={view} className={`messages ${view === "side" || view === "actor" ? "side-chat-messages" : ""} ${view === "actor" ? "actor-room-messages" : ""}`} style={{ width: "100%", height: "auto" }}>
    <section className={view === "side" || view === "actor" ? "side-chat-exchange" : undefined}><article className="side-chat-bubble"><div className="message assistant side-chat-answer"><div className="message-content"><MarkdownContent>{text}</MarkdownContent></div></div></article></section>
  </div>)}
  <div data-view="non-chat"><MarkdownContent>{text}</MarkdownContent></div>
</>);
