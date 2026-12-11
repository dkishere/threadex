import { createRoot } from "react-dom/client";
import { MessageTimeline } from "../../src/client/ThreadexApp";
import { INTENT_APPROVAL_METHOD } from "../../src/intentApproval";
import { WorkspaceManagerDisplayContext } from "../../src/client/WorkspaceManagerPanel";

const params = { title: "Deploy the isolated fixture", scope: "Fixture scope", exclusions: "Other projects", consequences: "None", actions: ["Run fixture"] };
const approved = new URLSearchParams(location.search).has("approved");
const item = { id: "approval", itemType: "approval", eventType: "item.completed", approvalId: "fixture", sessionId: "fixture", turnId: "fixture", method: INTENT_APPROVAL_METHOD, params, status: approved ? "resolved" : "pending", decision: approved ? { outcome: "approved", actions: params.actions, constraints: "" } : undefined };
const segments = [{ id: "approval", type: "live", item }];
const embedded = new URLSearchParams(location.search).has("embedded");
createRoot(document.getElementById("root")!).render(<WorkspaceManagerDisplayContext.Provider value={embedded}><main style={{ maxWidth: 320 }}><MessageTimeline segments={segments} running anchorPrefix="fixture" sessionId="fixture" turnId="fixture" /></main></WorkspaceManagerDisplayContext.Provider>);
