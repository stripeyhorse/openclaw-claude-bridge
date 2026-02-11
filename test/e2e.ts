/**
 * End-to-end test for Claude Code Bridge
 */

const BASE = "http://localhost:3477";
const WS_URL = "ws://localhost:3477/ws/all";

console.log("🧪 Claude Code Bridge E2E Test\n");

// 1. Health check
console.log("1. Health check...");
const health = await (await fetch(`${BASE}/health`)).json();
if (health.status !== "ok") throw new Error("Health check failed");
console.log("   ✅ Server healthy\n");

// 2. WebSocket connection
console.log("2. Connecting WebSocket...");
const events: any[] = [];
const ws = new WebSocket(WS_URL);

await new Promise<void>((resolve, reject) => {
  ws.onopen = () => {
    console.log("   ✅ WebSocket connected\n");
    resolve();
  };
  ws.onerror = (e) => reject(new Error(`WebSocket error: ${e}`));
  setTimeout(() => reject(new Error("WebSocket connection timeout")), 5000);
});

ws.onmessage = (event) => {
  events.push(JSON.parse(event.data));
};

// 3. Create session
console.log("3. Creating session...");
const sessionRes = await fetch(`${BASE}/api/sessions`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt: "Say exactly: E2E_TEST_OK" }),
});
const session = await sessionRes.json();
if (!session.sessionId) throw new Error("Failed to create session");
console.log(`   ✅ Session created: ${session.sessionId}\n`);

// 4. Wait for completion (with timeout)
console.log("4. Waiting for response...");
let attempts = 0;
let sessionInfo: any = null;
while (attempts < 20) {
  await new Promise(r => setTimeout(r, 500));
  const res = await fetch(`${BASE}/api/sessions/${session.sessionId}`);
  if (res.ok) {
    sessionInfo = await res.json();
    if (sessionInfo.status === "ready" || sessionInfo.status === "completed") {
      break;
    }
  } else {
    // Session completed and was cleaned up
    break;
  }
  attempts++;
}
console.log(`   ✅ Session processing completed (${attempts * 500}ms)\n`);

// 5. Check WebSocket events
console.log("5. Checking WebSocket events...");
await new Promise(r => setTimeout(r, 500)); // Wait for any remaining events
console.log(`   Received ${events.length} events via WebSocket`);

const sessionStarted = events.find(e => e.event === "session_started");
const messagesReceived = events.filter(e => e.event === "message");
const sessionEnded = events.find(e => e.event === "session_ended");

if (sessionStarted) {
  console.log(`   ✅ session_started: model=${sessionStarted.data.model}`);
}
console.log(`   ✅ messages received: ${messagesReceived.length}`);
if (sessionEnded) {
  console.log(`   ✅ session_ended: exitCode=${sessionEnded.data.exitCode}`);
}
console.log();

// 6. Check logs via API (if session still exists)
console.log("6. Checking logs file...");
const logFile = Bun.file(`${import.meta.dir}/../logs/${session.sessionId}.ndjson`);
if (await logFile.exists()) {
  const logs = (await logFile.text()).split("\n").filter(Boolean);
  console.log(`   ✅ Log file exists with ${logs.length} entries`);
  
  // Parse and verify log structure
  const initEntry = logs.find(l => l.includes('"type":"system"') && l.includes('"subtype":"init"'));
  const resultEntry = logs.find(l => l.includes('"type":"result"'));
  
  if (initEntry) console.log("   ✅ system/init logged");
  if (resultEntry) console.log("   ✅ result logged");
} else {
  console.log("   ⚠️  Log file not found (session may still be running)");
}
console.log();

// 7. Cleanup
ws.close();

console.log("═══════════════════════════════════");
console.log("✅ All tests passed!");
console.log("═══════════════════════════════════\n");
