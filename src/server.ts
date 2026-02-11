/**
 * Claude Code Bridge - WebSocket Server
 *
 * Exposes Claude Code CLI sessions over WebSocket + HTTP for OpenClaw observability.
 *
 * WebSocket endpoints:
 *   /ws/session/:sessionId  - Subscribe to session events (observe)
 *   /ws/all                 - Subscribe to ALL session events
 *
 * HTTP endpoints:
 *   POST   /api/sessions                        - Create a new session
 *   GET    /api/sessions                        - List all sessions
 *   GET    /api/sessions/:id                    - Get session info
 *   POST   /api/sessions/:id/prompt             - Send a prompt
 *   POST   /api/sessions/:id/approve/:requestId - Approve tool use
 *   POST   /api/sessions/:id/deny/:requestId    - Deny tool use
 *   GET    /api/sessions/:id/pending             - Get pending tool requests
 *   GET    /api/sessions/:id/logs               - Get session logs
 *   DELETE /api/sessions/:id                    - Kill session
 *   GET    /health                              - Health check
 */

import { config } from "../config.ts";
import { sessionStore, ClaudeSession } from "./session.ts";
import type { BridgeEvent, SendPromptRequest } from "./protocol.ts";

// ─── WebSocket Client Tracking ──────────────────────────────────────────────

interface WsClient {
  ws: ServerWebSocket<WsClientData>;
  sessionFilter: string | null; // null = all sessions
}

interface WsClientData {
  sessionFilter: string | null;
  id: string;
}

const wsClients = new Map<string, WsClient>();
let clientCounter = 0;

function broadcastEvent(event: BridgeEvent): void {
  const payload = JSON.stringify(event);
  for (const client of wsClients.values()) {
    if (client.sessionFilter === null || client.sessionFilter === event.sessionId) {
      try {
        client.ws.send(payload);
      } catch {
        // Client disconnected
      }
    }
  }
}

// ─── HTTP Request Handling ──────────────────────────────────────────────────

type ServerWebSocket<T> = {
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  data: T;
};

// CORS headers for browser access
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(data: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}

function errorResponse(message: string, status: number = 400): Response {
  return jsonResponse({ error: message }, status);
}

async function handleRequest(req: Request, server: any): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;

  // Handle CORS preflight
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  // ─── WebSocket Upgrade ──────────────────────────────────────────────

  if (path.startsWith("/ws/")) {
    let sessionFilter: string | null = null;

    if (path.startsWith("/ws/session/")) {
      sessionFilter = path.replace("/ws/session/", "");
    }
    // /ws/all → sessionFilter = null (all sessions)

    const upgraded = server.upgrade(req, {
      data: {
        sessionFilter,
        id: `ws-${++clientCounter}`,
      } as WsClientData,
    });

    if (upgraded) {
      return new Response(null, { status: 101 });
    }
    return errorResponse("WebSocket upgrade failed", 500);
  }

  // ─── Health Check ───────────────────────────────────────────────────

  if (path === "/health" && method === "GET") {
    return jsonResponse({
      status: "ok",
      sessions: sessionStore.size,
      uptime: process.uptime(),
      version: "1.0.0",
    });
  }

  // ─── Create Session ─────────────────────────────────────────────────

  if (path === "/api/sessions" && method === "POST") {
    try {
      const body = await req.json() as {
        sessionId?: string;
        cwd?: string;
        prompt?: string;
      };

      const sessionId = body.sessionId || crypto.randomUUID();
      const session = sessionStore.create(sessionId, body.cwd);

      // Subscribe to events for broadcast
      session.on("bridge_event", (event: BridgeEvent) => {
        broadcastEvent(event);
      });

      // Start the CLI process (returns immediately — Claude CLI buffers
      // system/init until it receives stdin input, so no waiting needed).
      await session.start();

      // Send the initial prompt if provided. This triggers the CLI to emit
      // system/init followed by the response on stdout.
      if (body.prompt) {
        session.sendPrompt(body.prompt);
      }

      return jsonResponse({
        sessionId,
        status: session.status,
        info: session.getInfo(),
      }, 201);
    } catch (e) {
      return errorResponse(String(e), 400);
    }
  }

  // ─── List Sessions ──────────────────────────────────────────────────

  if (path === "/api/sessions" && method === "GET") {
    const sessions = sessionStore.getAll().map((s) => s.getInfo());
    return jsonResponse({ sessions });
  }

  // ─── Session-specific routes ────────────────────────────────────────

  const sessionMatch = path.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
  if (sessionMatch) {
    const sessionId = sessionMatch[1];
    const subpath = sessionMatch[2] || "";
    const session = sessionStore.get(sessionId);

    if (!session) {
      return errorResponse(`Session ${sessionId} not found`, 404);
    }

    // GET /api/sessions/:id
    if (!subpath && method === "GET") {
      return jsonResponse(session.getInfo());
    }

    // DELETE /api/sessions/:id
    if (!subpath && method === "DELETE") {
      sessionStore.delete(sessionId);
      return jsonResponse({ deleted: true });
    }

    // POST /api/sessions/:id/prompt
    if (subpath === "/prompt" && method === "POST") {
      try {
        const body = await req.json() as SendPromptRequest;
        if (!body.prompt) {
          return errorResponse("Missing 'prompt' field");
        }
        session.sendPrompt(body.prompt);
        return jsonResponse({ sent: true, turns: session.turns });
      } catch (e) {
        return errorResponse(String(e), 400);
      }
    }

    // GET /api/sessions/:id/pending
    if (subpath === "/pending" && method === "GET") {
      return jsonResponse({
        pending: session.getPendingToolRequests(),
      });
    }

    // POST /api/sessions/:id/approve/:requestId
    const approveMatch = subpath.match(/^\/approve\/(.+)$/);
    if (approveMatch && method === "POST") {
      try {
        await session.respondToToolRequest(approveMatch[1], "approve");
        return jsonResponse({ approved: true });
      } catch (e) {
        return errorResponse(String(e), 400);
      }
    }

    // POST /api/sessions/:id/deny/:requestId
    const denyMatch = subpath.match(/^\/deny\/(.+)$/);
    if (denyMatch && method === "POST") {
      try {
        await session.respondToToolRequest(denyMatch[1], "deny");
        return jsonResponse({ denied: true });
      } catch (e) {
        return errorResponse(String(e), 400);
      }
    }

    // GET /api/sessions/:id/logs
    if (subpath === "/logs" && method === "GET") {
      const logs = await session.getLogs();
      return jsonResponse({ logs, logFile: session.getLogPath() });
    }
  }

  // ─── 404 ────────────────────────────────────────────────────────────

  return errorResponse(`Not found: ${method} ${path}`, 404);
}

// ─── Start Server ───────────────────────────────────────────────────────────

const server = Bun.serve({
  port: config.port,
  hostname: config.host,

  fetch(req, server) {
    return handleRequest(req, server);
  },

  websocket: {
    open(ws: ServerWebSocket<WsClientData>) {
      const id = ws.data.id;
      wsClients.set(id, {
        ws,
        sessionFilter: ws.data.sessionFilter,
      });
      console.log(
        `[ws] Client ${id} connected (filter: ${ws.data.sessionFilter || "all"})`
      );
    },

    message(ws: ServerWebSocket<WsClientData>, message: string | Buffer) {
      // Clients can send commands via WebSocket too
      try {
        const data = JSON.parse(typeof message === "string" ? message : message.toString());

        if (data.action === "prompt" && data.sessionId && data.prompt) {
          const session = sessionStore.get(data.sessionId);
          if (session) {
            try {
              session.sendPrompt(data.prompt);
            } catch (e) {
              ws.send(JSON.stringify({ error: String(e) }));
            }
          } else {
            ws.send(JSON.stringify({ error: `Session ${data.sessionId} not found` }));
          }
        }

        if (data.action === "approve" && data.sessionId && data.requestId) {
          const session = sessionStore.get(data.sessionId);
          if (session) {
            try {
              session.respondToToolRequest(data.requestId, "approve");
            } catch (e) {
              ws.send(JSON.stringify({ error: String(e) }));
            }
          }
        }

        if (data.action === "deny" && data.sessionId && data.requestId) {
          const session = sessionStore.get(data.sessionId);
          if (session) {
            try {
              session.respondToToolRequest(data.requestId, "deny");
            } catch (e) {
              ws.send(JSON.stringify({ error: String(e) }));
            }
          }
        }
      } catch {
        // Ignore unparseable messages
      }
    },

    close(ws: ServerWebSocket<WsClientData>) {
      const id = ws.data.id;
      wsClients.delete(id);
      console.log(`[ws] Client ${id} disconnected`);
    },
  },
});

console.log(`
╔══════════════════════════════════════════════════════════╗
║         Claude Code Bridge v1.0.0                       ║
╠══════════════════════════════════════════════════════════╣
║  HTTP API:    http://${config.host}:${config.port}/api/sessions      ║
║  WebSocket:   ws://${config.host}:${config.port}/ws/all              ║
║  Health:      http://${config.host}:${config.port}/health            ║
║                                                          ║
║  Auto-approve tools: ${config.autoApproveTools ? "YES" : "NO "}                            ║
║  Max sessions:       ${String(config.maxSessions).padEnd(4)}                           ║
║  Log directory:      ${config.logDir.slice(-30).padEnd(30)} ║
╚══════════════════════════════════════════════════════════╝
`);

export { server };
