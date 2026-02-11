# Claude Code Bridge

OpenClaw-native WebSocket bridge for Claude Code CLI. Spawns Claude Code processes with stream-json I/O, captures the full NDJSON message exchange, and exposes it over WebSocket + HTTP for observability and control.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│  Claude Code Bridge (Bun WebSocket Server)              │
│  ws://localhost:3477                                     │
│                                                          │
│  ┌──────────────┐    ┌──────────────────────────────┐   │
│  │ HTTP API     │    │ Claude Code CLI Process       │   │
│  │ /api/sessions│◄──►│ --print --output-format       │   │
│  │ /api/.../    │    │   stream-json                 │   │
│  │ prompt       │    │ --input-format stream-json    │   │
│  └──────────────┘    │ --verbose                     │   │
│                       │                               │   │
│  ┌──────────────┐    │ stdin ◄── user messages       │   │
│  │ WebSocket    │    │ stdout ──► NDJSON stream      │   │
│  │ /ws/all      │◄───│ stderr ──► debug/errors       │   │
│  │ /ws/session/ │    └──────────────────────────────┘   │
│  │   :sessionId │                                        │
│  └──────────────┘    ┌──────────────────────────────┐   │
│                       │ NDJSON Log Files              │   │
│                       │ logs/:sessionId.ndjson        │   │
│                       └──────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
```

## Quick Start

```bash
# Install dependencies
cd ~/clawd/claude-code-bridge
bun install

# Start the bridge
bun run start

# Or with file watching
bun run dev
```

## HTTP API

### Health Check
```bash
curl http://localhost:3477/health
```

### Create a Session
```bash
curl -X POST http://localhost:3477/api/sessions \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Hello, list files in current directory"}'
```

With custom session ID and working directory:
```bash
curl -X POST http://localhost:3477/api/sessions \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "my-session-1",
    "cwd": "/path/to/project",
    "prompt": "Explain this codebase"
  }'
```

### List Sessions
```bash
curl http://localhost:3477/api/sessions
```

### Get Session Info
```bash
curl http://localhost:3477/api/sessions/:sessionId
```

### Send a Prompt
```bash
curl -X POST http://localhost:3477/api/sessions/:sessionId/prompt \
  -H "Content-Type: application/json" \
  -d '{"prompt": "Now refactor the main function"}'
```

### View Pending Tool Requests (manual approval mode)
```bash
curl http://localhost:3477/api/sessions/:sessionId/pending
```

### Approve/Deny Tool Use
```bash
# Approve
curl -X POST http://localhost:3477/api/sessions/:sessionId/approve/:requestId

# Deny
curl -X POST http://localhost:3477/api/sessions/:sessionId/deny/:requestId
```

### Get Session Logs
```bash
curl http://localhost:3477/api/sessions/:sessionId/logs
```

### Kill Session
```bash
curl -X DELETE http://localhost:3477/api/sessions/:sessionId
```

## WebSocket API

### Subscribe to All Events
```javascript
const ws = new WebSocket("ws://localhost:3477/ws/all");
ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  console.log(`[${data.event}] Session ${data.sessionId}:`, data.data);
};
```

### Subscribe to Specific Session
```javascript
const ws = new WebSocket("ws://localhost:3477/ws/session/my-session-1");
```

### Send Commands via WebSocket
```javascript
// Send a prompt
ws.send(JSON.stringify({
  action: "prompt",
  sessionId: "my-session-1",
  prompt: "What files changed?"
}));

// Approve tool use
ws.send(JSON.stringify({
  action: "approve",
  sessionId: "my-session-1",
  requestId: "request-uuid"
}));
```

## Event Types

Events broadcast over WebSocket:

| Event | Description |
|-------|-------------|
| `session_started` | Claude CLI initialized (includes model, tools, version) |
| `session_ended` | Session completed or errored |
| `message` | Any message from Claude (assistant, stream_event, result) |
| `tool_request` | Tool permission request (only when auto-approve is off) |
| `error` | Error occurred |

## Configuration

Environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `BRIDGE_PORT` | `3477` | Server port |
| `BRIDGE_HOST` | `localhost` | Bind host |
| `CLAUDE_PATH` | `/Users/kenzebra/.local/bin/claude` | Path to Claude CLI |
| `AUTO_APPROVE` | `true` | Auto-approve tool requests |
| `DEFAULT_CWD` | `process.cwd()` | Default working directory |
| `LOG_DIR` | `./logs` | NDJSON log directory |
| `MAX_SESSIONS` | `5` | Max concurrent sessions |
| `SESSION_IDLE_TIMEOUT` | `600000` | Idle timeout (ms) |
| `CLAUDE_MODEL` | (default) | Model override |
| `PERMISSION_MODE` | `default` | Claude permission mode |

## NDJSON Log Format

Each log line is a JSON object:

```json
{"ts":1707550000000,"dir":"in","msg":{"type":"system","subtype":"init",...}}
{"ts":1707550000100,"dir":"out","msg":{"type":"user","message":{"role":"user",...}}}
{"ts":1707550001000,"dir":"in","msg":{"type":"assistant","message":{...}}}
{"ts":1707550002000,"dir":"in","msg":{"type":"result","subtype":"success",...}}
```

Directions:
- `in` — Message from Claude CLI (stdout)
- `out` — Message sent to Claude CLI (stdin)
- `bridge` — Internal bridge events (errors, state changes)

## Claude Code Stream JSON Protocol

The bridge communicates with Claude Code CLI using the stream-json protocol:

1. **CLI → Bridge:** `system/init` (session info, tools, model)
2. **Bridge → CLI:** `user` messages (prompts)
3. **CLI → Bridge:** `assistant` (full responses with tool_use blocks)
4. **CLI → Bridge:** `stream_event` (token-by-token with --verbose)
5. **CLI → Bridge:** `result` (completion with cost/usage)
6. **CLI → Bridge:** `control_request` (tool permission requests)
7. **Bridge → CLI:** `control_response` (approve/deny)

## Testing

```bash
# Start the server first
bun run start &

# Run smoke tests
bun run test
```
