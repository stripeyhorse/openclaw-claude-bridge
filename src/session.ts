/**
 * Claude Code Session Manager
 *
 * Manages the lifecycle of a Claude Code CLI process:
 * - Spawns the CLI with stream-json I/O
 * - Parses NDJSON from stdout
 * - Sends user messages via stdin
 * - Handles tool permission requests
 * - Emits events for WebSocket broadcast
 */

import { Subprocess } from "bun";
import { EventEmitter } from "events";
import { config } from "../config.ts";
import { SessionLogger } from "./logger.ts";
import type {
  ClaudeMessage,
  SystemInit,
  AssistantMessage,
  ResultMessage,
  ControlRequest,
  UserMessage,
  ControlResponse,
  SessionInfo,
  BridgeEvent,
} from "./protocol.ts";

export interface PendingToolRequest {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  receivedAt: number;
}

export class ClaudeSession extends EventEmitter {
  public readonly sessionId: string;
  public claudeSessionId?: string;
  public status: SessionInfo["status"] = "starting";
  public model?: string;
  public tools?: string[];
  public cwd: string;
  public startedAt: number;
  public lastActivityAt: number;
  public turns: number = 0;
  public totalCostUsd: number = 0;
  public messageCount: number = 0;

  private proc: Subprocess | null = null;
  private logger: SessionLogger;
  private pendingToolRequests: Map<string, PendingToolRequest> = new Map();
  private buffer: string = "";
  private idleTimer: Timer | null = null;

  constructor(sessionId: string, cwd?: string) {
    super();
    this.sessionId = sessionId;
    this.cwd = cwd || config.defaultCwd;
    this.startedAt = Date.now();
    this.lastActivityAt = Date.now();
    this.logger = new SessionLogger(sessionId);
  }

  /** Start the Claude Code CLI process. */
  async start(): Promise<void> {
    const args: string[] = [
      config.claudePath,
      "--print",
      "--output-format", "stream-json",
      "--input-format", "stream-json",
      "--verbose",
    ];

    if (config.defaultModel) {
      args.push("--model", config.defaultModel);
    }

    if (config.permissionMode === "bypassPermissions") {
      args.push("--dangerously-skip-permissions");
    } else if (config.permissionMode !== "default") {
      args.push("--permission-mode", config.permissionMode);
    }

    this.logger.log("bridge", {
      event: "session_starting",
      args,
      cwd: this.cwd,
    });

    this.proc = Bun.spawn(args, {
      cwd: this.cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        TERM: "dumb",
        NO_COLOR: "1",
      },
    });

    // Set up stdout reader (NDJSON stream)
    this.readStream(this.proc.stdout, "stdout");

    // Set up stderr reader (errors/debug)
    this.readStream(this.proc.stderr, "stderr");

    // Handle process exit
    this.proc.exited.then((code) => {
      this.logger.log("bridge", { event: "process_exited", code });
      if (this.status !== "completed") {
        this.status = code === 0 ? "completed" : "error";
      }
      this.emitBridgeEvent("session_ended", { exitCode: code, status: this.status });
      this.cleanup();
    });

    // Claude CLI buffers system/init until it receives stdin input.
    // The session is ready for prompts immediately — system/init will arrive
    // alongside the first response once stdin data triggers it.
    this.status = "ready";
    this.resetIdleTimer();
  }

  /** Send a user prompt to Claude */
  sendPrompt(text: string): void {
    if (!this.proc || this.status === "completed" || this.status === "error") {
      throw new Error(`Session ${this.sessionId} is not active (status: ${this.status})`);
    }

    const msg: UserMessage = {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "text", text }],
      },
    };

    this.writeToStdin(msg);
    this.status = "active";
    this.turns++;
    this.resetIdleTimer();
  }

  /** Respond to a tool permission request */
  async respondToToolRequest(requestId: string, decision: "approve" | "deny"): Promise<void> {
    const pending = this.pendingToolRequests.get(requestId);
    if (!pending) {
      throw new Error(`No pending tool request with id ${requestId}`);
    }

    const msg: ControlResponse = {
      type: "control_response",
      decision,
      request_id: requestId,
    };

    this.writeToStdin(msg);
    this.pendingToolRequests.delete(requestId);
  }

  /** Get pending tool approval requests */
  getPendingToolRequests(): PendingToolRequest[] {
    return Array.from(this.pendingToolRequests.values());
  }

  /** Get session info */
  getInfo(): SessionInfo {
    return {
      sessionId: this.sessionId,
      claudeSessionId: this.claudeSessionId,
      status: this.status,
      model: this.model,
      tools: this.tools,
      cwd: this.cwd,
      startedAt: this.startedAt,
      lastActivityAt: this.lastActivityAt,
      turns: this.turns,
      totalCostUsd: this.totalCostUsd,
      messageCount: this.messageCount,
    };
  }

  /** Kill the session */
  async kill(): Promise<void> {
    this.logger.log("bridge", { event: "session_killed" });
    this.status = "completed";
    if (this.proc) {
      this.proc.kill();
    }
    this.cleanup();
  }

  /** Get the log file path */
  getLogPath(): string {
    return this.logger.getPath();
  }

  /** Read all log entries */
  async getLogs() {
    return this.logger.readAll();
  }

  // ─── Private ────────────────────────────────────────────────────────────

  private async readStream(
    stream: ReadableStream<Uint8Array>,
    source: "stdout" | "stderr"
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const text = decoder.decode(value, { stream: true });

        if (source === "stderr") {
          // Log stderr but don't parse as NDJSON
          const trimmed = text.trim();
          if (trimmed) {
            this.logger.log("bridge", { event: "stderr", text: trimmed });
          }
          continue;
        }

        // Buffer and parse NDJSON lines from stdout
        this.buffer += text;
        const lines = this.buffer.split("\n");
        // Keep incomplete last line in buffer
        this.buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          try {
            const msg = JSON.parse(trimmed) as ClaudeMessage;
            this.handleMessage(msg);
          } catch (e) {
            this.logger.log("bridge", {
              event: "parse_error",
              line: trimmed,
              error: String(e),
            });
          }
        }
      }
    } catch (e) {
      if (String(e).includes("stream closed")) {
        // Expected on process exit
        return;
      }
      this.logger.log("bridge", {
        event: "stream_error",
        source,
        error: String(e),
      });
    }
  }

  private handleMessage(msg: ClaudeMessage): void {
    this.messageCount++;
    this.lastActivityAt = Date.now();
    this.logger.log("in", msg);
    this.resetIdleTimer();

    switch (msg.type) {
      case "system":
        if ((msg as any).subtype === "init") {
          this.handleInit(msg as SystemInit);
        }
        break;

      case "assistant": {
        const assistantMsg = msg as AssistantMessage;
        if (assistantMsg.error) {
          this.logger.log("bridge", {
            event: "assistant_error",
            error: assistantMsg.error,
          });
        }
        this.emitBridgeEvent("message", msg);
        break;
      }

      case "stream_event":
        // Forward stream events for real-time observation
        this.emitBridgeEvent("message", msg);
        break;

      case "result":
        this.handleResult(msg as ResultMessage);
        break;

      case "control_request":
        this.handleControlRequest(msg as ControlRequest);
        break;

      default:
        // Forward unknown message types
        this.emitBridgeEvent("message", msg);
        break;
    }
  }

  private handleInit(msg: SystemInit): void {
    this.claudeSessionId = msg.session_id;
    this.model = msg.model;
    this.tools = msg.tools;
    this.cwd = msg.cwd;

    this.emitBridgeEvent("session_started", {
      claudeSessionId: msg.session_id,
      model: msg.model,
      tools: msg.tools,
      cwd: msg.cwd,
      version: msg.claude_code_version,
    });
  }

  private handleResult(msg: ResultMessage): void {
    this.totalCostUsd = msg.total_cost_usd;

    if (msg.is_error) {
      this.logger.log("bridge", {
        event: "result_error",
        result: msg.result,
        subtype: msg.subtype,
      });
      // Auth failures and other errors: session is still usable for retry
      this.status = msg.subtype === "error" ? "error" : "ready";
    } else {
      this.status = "ready"; // Ready for next prompt
    }

    this.emitBridgeEvent("message", msg);
  }

  private handleControlRequest(msg: ControlRequest): void {
    if (msg.subtype === "can_use_tool") {
      const request: PendingToolRequest = {
        requestId: msg.uuid,
        toolName: msg.tool_name,
        toolInput: msg.tool_input,
        receivedAt: Date.now(),
      };

      if (config.autoApproveTools) {
        // Store first so respondToToolRequest can find it
        this.pendingToolRequests.set(msg.uuid, request);
        this.logger.log("bridge", {
          event: "auto_approve_tool",
          tool: msg.tool_name,
          requestId: msg.uuid,
        });
        this.respondToToolRequest(msg.uuid, "approve").catch((e) => {
          this.logger.log("bridge", {
            event: "auto_approve_error",
            error: String(e),
          });
        });
      } else {
        // Queue for manual approval
        this.pendingToolRequests.set(msg.uuid, request);
        this.emitBridgeEvent("tool_request", request);
      }
    }
  }

  private writeToStdin(msg: unknown): void {
    if (!this.proc?.stdin) {
      throw new Error("Process stdin not available");
    }

    const line = JSON.stringify(msg) + "\n";
    this.logger.log("out", msg);

    // Bun's stdin is a FileSink with .write() and .flush()
    (this.proc.stdin as any).write(line);
    (this.proc.stdin as any).flush();
  }

  private emitBridgeEvent(
    event: BridgeEvent["event"],
    data: unknown
  ): void {
    const bridgeEvent: BridgeEvent = {
      event,
      sessionId: this.sessionId,
      ts: Date.now(),
      data,
    };
    this.emit("bridge_event", bridgeEvent);
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      this.logger.log("bridge", { event: "idle_timeout" });
      this.kill();
    }, config.sessionIdleTimeoutMs);
  }

  private cleanup(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.proc = null;
  }
}

// ─── Session Store ────────────────────────────────────────────────────────────

class SessionStore {
  private sessions: Map<string, ClaudeSession> = new Map();

  create(sessionId: string, cwd?: string): ClaudeSession {
    if (this.sessions.size >= config.maxSessions) {
      throw new Error(`Max sessions (${config.maxSessions}) reached`);
    }
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }

    const session = new ClaudeSession(sessionId, cwd);
    this.sessions.set(sessionId, session);

    // Clean up on session end
    session.on("bridge_event", (event: BridgeEvent) => {
      if (event.event === "session_ended") {
        // Keep in map for a bit so logs can be retrieved
        setTimeout(() => {
          this.sessions.delete(sessionId);
        }, 60000); // Keep for 1 minute after end
      }
    });

    return session;
  }

  get(sessionId: string): ClaudeSession | undefined {
    return this.sessions.get(sessionId);
  }

  getAll(): ClaudeSession[] {
    return Array.from(this.sessions.values());
  }

  delete(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.kill();
      this.sessions.delete(sessionId);
      return true;
    }
    return false;
  }

  get size(): number {
    return this.sessions.size;
  }
}

export const sessionStore = new SessionStore();
