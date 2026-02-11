/**
 * Claude Code Bridge Configuration
 */
export const config = {
  /** WebSocket server port */
  port: parseInt(process.env.BRIDGE_PORT || "3477", 10),

  /** Host to bind to */
  host: process.env.BRIDGE_HOST || "0.0.0.0",

  /** Path to Claude Code CLI */
  claudePath: process.env.CLAUDE_PATH || "/Users/kenzebra/.local/bin/claude",

  /** Auto-approve tool use requests (set false for manual approval) */
  autoApproveTools: process.env.AUTO_APPROVE !== "false",

  /** Default working directory for spawned Claude sessions */
  defaultCwd: process.env.DEFAULT_CWD || process.cwd(),

  /** Log directory for NDJSON session logs */
  logDir: process.env.LOG_DIR || new URL("./logs", import.meta.url).pathname,

  /** Max sessions allowed concurrently */
  maxSessions: parseInt(process.env.MAX_SESSIONS || "5", 10),

  /** Session idle timeout (ms) - kill session after this long with no messages */
  sessionIdleTimeoutMs: parseInt(process.env.SESSION_IDLE_TIMEOUT || "600000", 10), // 10 min

  /** Default model to use */
  defaultModel: process.env.CLAUDE_MODEL || undefined,

  /** Permission mode for Claude CLI */
  permissionMode: process.env.PERMISSION_MODE || "default",

  /** Verbose mode - enables stream_event messages */
  verbose: true,
} as const;

export type Config = typeof config;
