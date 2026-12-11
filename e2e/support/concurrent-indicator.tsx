import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConcurrentPanel } from "../../src/client/ConcurrentPanel";

function Harness() {
  const [sessionId, setSessionId] = useState("first");
  return <><button onClick={() => setSessionId("second")}>Switch session</button>
    <div className="content-header-actions" />
    <ConcurrentPanel sessionId={sessionId} sourceTurnId={null} onClose={() => {}} onOpen={() => {}} />
  </>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
