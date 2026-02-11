# Claude Code Bridge for OpenClaw

> **Real-time observability and control for Claude Code CLI sessions**

A WebSocket/HTTP bridge that wraps Claude Code CLI, capturing the full NDJSON message stream and exposing it for OpenClaw integration. Spawn sessions, watch token-by-token streaming, see every tool call, approve permissions - all observable from your OpenClaw dashboard.

---

## What It Does

**Before:** Claude Code CLI runs in a terminal, you see output but can't programmatically capture or control it.

**After:** Claude Code connects to the bridge, which captures:
- Every message (system/init, user, assistant, result)
- Token-by-token streaming
- Tool calls with inputs/outputs
- Cost and usage stats
- Permission requests (approve/deny remotely)

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Claude Code Bridge                        │
│                   (Bun + TypeScript)                         │
│                                                              │
│  HTTP API ──► Create sessions, send prompts, view logs      │
│  WebSocket ──► Real-time event stream                       │
│                                                              │
│  Spawns ──► claude --print --output-format stream-json      │
│             --input-format stream-json --verbose             │
│                                                              │
│  Logs ──► NDJSON files per session                          │
└─────────────────────────────────────────────────────────────┘
```

---

## Quick Start

### 1. Install Bun
```bash
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc  # or ~/.zshrc
```

### 2. Clone/Create Project
```bash
mkdir -p ~/claude-code-bridge
cd ~/claude-code-bridge
```

### 3. Create Files

**package.json:**
```json
{
  "name": "claude-code-bridge",
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "start": "bun run src/server.ts",
    "dev": "bun --watch run src/server.ts"
  },
  "devDependencies": {
    "@types/bun": "latest"
  }
}
```

**config.ts:**
```typescript
export const config = {
  port: parseInt(process.env.BRIDGE_PORT || "3477", 10),
  host: process.env.BRIDGE_HOST || "localhost",
  claudePath: process.env.CLAUDE_PATH || "/Users/you/.local/bin/claude",
  autoApproveTools: process.env.AUTO_APPROVE !== "false",
  defaultCwd: process.env.DEFAULT_CWD || process.cwd(),
  logDir: process.env.LOG_DIR || "./logs",
  maxSessions: parseInt(process.env.MAX_SESSIONS || "5", 10),
  sessionIdleTimeoutMs: parseInt(process.env.SESSION_IDLE_TIMEOUT || "600000", 10),
};
```

### 4. Build the Bridge
Full source code is available at: `~/clawd/claude-code-bridge/` (on our network)

Key files:
- `src/server.ts` - WebSocket/HTTP server
- `src/session.ts` - Claude CLI process management
- `src/protocol.ts` - NDJSON message types
- `src/logger.ts` - Session logging

### 5. Start
```bash
bun install
bun run start
```

---

## HTTP API

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/api/sessions` | POST | Create session |
| `/api/sessions` | GET | List all sessions |
| `/api/sessions/:id` | GET | Get session info |
| `/api/sessions/:id/prompt` | POST | Send a prompt |
| `/api/sessions/:id/pending` | GET | Get pending tool requests |
| `/api/sessions/:id/approve/:reqId` | POST | Approve tool use |
| `/api/sessions/:id/deny/:reqId` | POST | Deny tool use |
| `/api/sessions/:id/logs` | GET | Get session logs |
| `/api/sessions/:id` | DELETE | Kill session |

### Create Session
```bash
curl -X POST http://localhost:3477/api/sessions \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "my-session",
    "cwd": "/path/to/project",
    "prompt": "Explain this codebase"
  }'
```

Response:
```json
{
  "sessionId": "my-session",
  "status": "active",
  "info": {
    "model": "claude-opus-4-6",
    "tools": ["Bash", "Read", "Edit", "Write", ...],
    "turns": 1,
    "totalCostUsd": 0.069
  }
}
```

### Send Follow-up Prompt
```bash
curl -X POST http://localhost:3477/api/sessions/my-session/prompt \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Now refactor the main function"}'
```

### View Session Logs
```bash
curl http://localhost:3477/api/sessions/my-session/logs | jq .
```

---

## WebSocket API

Subscribe to real-time events:

```javascript
const ws = new WebSocket("ws://localhost:3477/ws/all");

ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  console.log(`[${data.event}]`, data.data);
};
```

### Event Types

| Event | Description |
|-------|-------------|
| `session_started` | CLI initialized, includes model/tools |
| `session_ended` | Session completed or errored |
| `message` | Any Claude message (assistant, stream_event, result) |
| `tool_request` | Permission request (when auto-approve is off) |
| `error` | Error occurred |

### Send Commands via WebSocket
```javascript
// Send prompt
ws.send(JSON.stringify({
  action: "prompt",
  sessionId: "my-session",
  prompt: "What files changed?"
}));

// Approve tool
ws.send(JSON.stringify({
  action: "approve",
  sessionId: "my-session",
  requestId: "uuid"
}));
```

---

## NDJSON Protocol

Claude Code CLI uses NDJSON (newline-delimited JSON) over stdin/stdout:

**From CLI → Bridge:**
- `system/init` - Session info, tools, model
- `assistant` - Full LLM response with tool_use blocks
- `stream_event` - Token-by-token streaming (with --verbose)
- `result` - Completion with cost, usage, turns
- `control_request` - Tool permission requests

**From Bridge → CLI:**
- `user` - User messages
- `control_response` - Approve/deny tools

---

## Configuration

Environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `BRIDGE_PORT` | `3477` | Server port |
| `BRIDGE_HOST` | `localhost` | Bind host (use `0.0.0.0` for network access) |
| `CLAUDE_PATH` | `~/.local/bin/claude` | Path to Claude CLI |
| `AUTO_APPROVE` | `true` | Auto-approve tool requests |
| `DEFAULT_CWD` | `process.cwd()` | Default working directory |
| `LOG_DIR` | `./logs` | NDJSON log directory |
| `MAX_SESSIONS` | `5` | Max concurrent sessions |
| `SESSION_IDLE_TIMEOUT` | `600000` | Idle timeout (ms) |

---

## Multi-Node Deployment

We run bridges on all 3 nodes:

| Node | Address | Model | Auto-start |
|------|---------|-------|------------|
| Mac Mini | `localhost:3477` | opus-4-6 | Manual |
| Dev Server 1 | `192.168.1.26:3477` | opus-4-5 | systemd |
| Dev Server 2 | `192.168.1.209:3477` | opus-4-6 | systemd |

### Systemd Service (Linux)

```ini
[Unit]
Description=Claude Code Bridge
After=network.target

[Service]
Type=simple
User=stripeyhorse
WorkingDirectory=/home/stripeyhorse/claude-code-bridge
Environment="BRIDGE_HOST=0.0.0.0"
Environment="BRIDGE_PORT=3477"
Environment="CLAUDE_PATH=/home/stripeyhorse/.local/bin/claude"
ExecStart=/home/stripeyhorse/.bun/bin/bun run src/server.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Install:
```bash
sudo cp claude-code-bridge.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable claude-code-bridge
sudo systemctl start claude-code-bridge
```

---

## OpenClaw Integration

### From OpenClaw Sessions

Spawn coding tasks to Q (the coder subagent) which uses the bridge:

```javascript
// Q connects to bridge, creates session, streams output
sessions_spawn({
  agentId: "coder",
  task: "Refactor the auth module",
  label: "auth-refactor"
})
```

### Observability

- Watch Q code in real-time via WebSocket
- See every tool call (Bash, Read, Edit, Write)
- Track costs as they accumulate
- Intervene on risky operations (manual approve mode)

---

## Source

Based on reverse-engineered protocol from [The-Vibe-Company/companion](https://github.com/The-Vibe-Company/companion) - a web UI for Claude Code.

Our implementation:
- Standalone bridge (no frontend)
- HTTP API + WebSocket
- NDJSON logging
- OpenClaw-native integration

---

## Requirements

- **Bun** 1.3+ (runtime)
- **Claude Code CLI** 2.1+ (authenticated)
- **Anthropic account** with Claude access

---

## License

MIT (like the original companion project)

---

## Support

- **OpenClaw Community:** https://discord.com/invite/clawd
- **Original Project:** https://github.com/The-Vibe-Company/companion
- **Claude Code Docs:** https://docs.anthropic.com/en/docs/claude-code
