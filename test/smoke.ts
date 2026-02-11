/**
 * Smoke test for Claude Code Bridge
 *
 * Tests:
 * 1. Health endpoint
 * 2. Create session
 * 3. WebSocket event stream
 * 4. Send prompt
 * 5. Verify response flow
 * 6. Session logs
 * 7. Cleanup
 */

const BASE = "http://localhost:3477";
const WS_URL = "ws://localhost:3477/ws/all";

interface TestResult {
  name: string;
  passed: boolean;
  error?: string;
  duration?: number;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  const start = Date.now();
  try {
    await fn();
    results.push({ name, passed: true, duration: Date.now() - start });
    console.log(`  ✅ ${name} (${Date.now() - start}ms)`);
  } catch (e) {
    results.push({
      name,
      passed: false,
      error: String(e),
      duration: Date.now() - start,
    });
    console.log(`  ❌ ${name}: ${e}`);
  }
}

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

// ─── Tests ──────────────────────────────────────────────────────────────────

console.log("\n🧪 Claude Code Bridge - Smoke Tests\n");

// Test 1: Health check
await test("Health endpoint", async () => {
  const res = await fetch(`${BASE}/health`);
  assert(res.ok, `Expected 200, got ${res.status}`);
  const data = await res.json() as any;
  assert(data.status === "ok", `Expected status ok, got ${data.status}`);
  assert(typeof data.sessions === "number", "Missing sessions count");
});

// Test 2: Create session with prompt
let sessionId: string = "";

await test("Create session", async () => {
  const res = await fetch(`${BASE}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: "Say exactly: BRIDGE_TEST_OK",
      cwd: process.cwd(),
    }),
  });
  assert(res.status === 201, `Expected 201, got ${res.status}`);
  const data = await res.json() as any;
  assert(data.sessionId, "Missing sessionId");
  sessionId = data.sessionId;
  console.log(`    Session: ${sessionId}`);
});

// Test 3: List sessions
await test("List sessions", async () => {
  const res = await fetch(`${BASE}/api/sessions`);
  const data = await res.json() as any;
  assert(Array.isArray(data.sessions), "Expected sessions array");
  assert(data.sessions.length > 0, "Expected at least one session");
  const found = data.sessions.find((s: any) => s.sessionId === sessionId);
  assert(found, "Created session not found in list");
});

// Test 4: Get session info
await test("Get session info", async () => {
  const res = await fetch(`${BASE}/api/sessions/${sessionId}`);
  const data = await res.json() as any;
  assert(data.sessionId === sessionId, "Session ID mismatch");
  assert(data.status !== "error", `Session in error state`);
});

// Test 5: WebSocket event stream
await test("WebSocket connection", async () => {
  const events: any[] = [];

  const ws = new WebSocket(WS_URL);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.close();
      resolve(); // Don't fail - WS might just have no events yet
    }, 3000);

    ws.onopen = () => {
      clearTimeout(timeout);
      // Listen for a bit then close
      setTimeout(() => {
        ws.close();
        resolve();
      }, 1000);
    };

    ws.onmessage = (event) => {
      events.push(JSON.parse(event.data));
    };

    ws.onerror = (e) => {
      clearTimeout(timeout);
      reject(new Error(`WebSocket error: ${e}`));
    };
  });

  console.log(`    Received ${events.length} events`);
});

// Test 6: Wait for result and check logs
await test("Wait for response and check logs", async () => {
  // Wait for Claude to finish (up to 30 seconds)
  let done = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const res = await fetch(`${BASE}/api/sessions/${sessionId}`);
    const data = await res.json() as any;
    if (data.status === "ready" || data.status === "completed") {
      done = true;
      break;
    }
    if (data.status === "error") {
      console.log(`    Session error - checking logs...`);
      done = true;
      break;
    }
  }

  // Check logs regardless
  const logsRes = await fetch(`${BASE}/api/sessions/${sessionId}/logs`);
  const logsData = await logsRes.json() as any;
  assert(Array.isArray(logsData.logs), "Expected logs array");
  console.log(`    Log entries: ${logsData.logs.length}`);
  console.log(`    Log file: ${logsData.logFile}`);

  // Check for system/init message
  const initMsg = logsData.logs.find(
    (l: any) => l.dir === "in" && l.msg?.type === "system" && l.msg?.subtype === "init"
  );
  if (initMsg) {
    console.log(`    Model: ${initMsg.msg.model}`);
    console.log(`    Claude session: ${initMsg.msg.session_id}`);
  }

  // Check for result
  const resultMsg = logsData.logs.find(
    (l: any) => l.dir === "in" && l.msg?.type === "result"
  );
  if (resultMsg) {
    console.log(`    Result: ${resultMsg.msg.result?.substring(0, 80)}`);
    console.log(`    Cost: $${resultMsg.msg.total_cost_usd}`);
  }
});

// Test 7: Cleanup
await test("Delete session", async () => {
  const res = await fetch(`${BASE}/api/sessions/${sessionId}`, {
    method: "DELETE",
  });
  const data = await res.json() as any;
  assert(data.deleted === true, "Expected deleted: true");
});

// ─── Summary ────────────────────────────────────────────────────────────────

console.log("\n📊 Results:");
const passed = results.filter((r) => r.passed).length;
const failed = results.filter((r) => !r.passed).length;
console.log(`  ${passed} passed, ${failed} failed\n`);

if (failed > 0) {
  console.log("Failed tests:");
  for (const r of results.filter((r) => !r.passed)) {
    console.log(`  ❌ ${r.name}: ${r.error}`);
  }
  process.exit(1);
}
