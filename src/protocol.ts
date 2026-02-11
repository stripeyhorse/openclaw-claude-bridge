/**
 * Claude Code Stream JSON Protocol Types
 *
 * Based on Claude Code CLI --output-format stream-json --input-format stream-json
 * Protocol is NDJSON over stdin/stdout (one JSON object per line).
 */

// ─── System Init ────────────────────────────────────────────────────────────

export interface SystemInit {
  type: "system";
  subtype: "init";
  cwd: string;
  session_id: string;
  tools: string[];
  mcp_servers: unknown[];
  model: string;
  permissionMode: string;
  slash_commands: string[];
  apiKeySource: string;
  claude_code_version: string;
  output_style: string;
  agents: string[];
  skills: string[];
  plugins: string[];
  uuid: string;
  fast_mode_state: string;
}

// ─── User Message (sent TO Claude) ──────────────────────────────────────────

export interface UserMessage {
  type: "user";
  message: {
    role: "user";
    content: ContentBlock[];
  };
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_result"; tool_use_id: string; content: string };

// ─── Assistant Message (received FROM Claude) ───────────────────────────────

export interface AssistantMessage {
  type: "assistant";
  message: {
    id: string;
    container: string | null;
    model: string;
    role: "assistant";
    stop_reason: string;
    stop_sequence: string;
    type: "message";
    usage: Usage;
    content: AssistantContentBlock[];
    context_management: unknown | null;
  };
  parent_tool_use_id: string | null;
  session_id: string;
  uuid: string;
  error?: string;
}

export type AssistantContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };

// ─── Stream Event (token-by-token, with --verbose) ──────────────────────────

export interface StreamEvent {
  type: "stream_event";
  subtype: string; // "content_block_delta", "message_start", etc.
  data: unknown;
  session_id: string;
}

// ─── Result ─────────────────────────────────────────────────────────────────

export interface ResultMessage {
  type: "result";
  subtype: "success" | "error";
  is_error: boolean;
  duration_ms: number;
  duration_api_ms: number;
  num_turns: number;
  result: string;
  stop_reason: string;
  session_id: string;
  total_cost_usd: number;
  usage: ResultUsage;
  modelUsage: Record<string, unknown>;
  permission_denials: unknown[];
  uuid: string;
}

// ─── Control Request (tool permission) ──────────────────────────────────────

export interface ControlRequest {
  type: "control_request";
  subtype: "can_use_tool";
  tool_name: string;
  tool_input: Record<string, unknown>;
  session_id: string;
  uuid: string;
}

// ─── Control Response (our approval/denial) ─────────────────────────────────

export interface ControlResponse {
  type: "control_response";
  decision: "approve" | "deny";
  request_id: string;
}

// ─── Usage Types ────────────────────────────────────────────────────────────

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  server_tool_use?: {
    web_search_requests: number;
    web_fetch_requests: number;
  };
  service_tier?: string | null;
  cache_creation?: {
    ephemeral_1h_input_tokens: number;
    ephemeral_5m_input_tokens: number;
  };
  inference_geo?: string | null;
  iterations?: unknown[] | null;
}

export interface ResultUsage extends Usage {
  service_tier: string;
}

// ─── Union Type ─────────────────────────────────────────────────────────────

export type ClaudeMessage =
  | SystemInit
  | AssistantMessage
  | StreamEvent
  | ResultMessage
  | ControlRequest;

export type BridgeMessage =
  | UserMessage
  | ControlResponse;

// ─── Bridge Events (emitted to WebSocket clients) ───────────────────────────

export interface BridgeEvent {
  /** Event type for routing */
  event: "session_started" | "session_ended" | "message" | "error" | "tool_request";
  /** Session this event belongs to */
  sessionId: string;
  /** Timestamp */
  ts: number;
  /** The actual data */
  data: unknown;
}

// ─── HTTP API Types ─────────────────────────────────────────────────────────

export interface SessionInfo {
  sessionId: string;
  claudeSessionId?: string;
  status: "starting" | "ready" | "active" | "completed" | "error";
  model?: string;
  tools?: string[];
  cwd: string;
  startedAt: number;
  lastActivityAt: number;
  turns: number;
  totalCostUsd: number;
  messageCount: number;
}

export interface SendPromptRequest {
  prompt: string;
}

export interface ToolApprovalRequest {
  requestId: string;
  decision: "approve" | "deny";
}
