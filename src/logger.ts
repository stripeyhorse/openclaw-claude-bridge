/**
 * NDJSON Session Logger
 *
 * Logs all messages for a session to a file for replay/debugging.
 * Format: One JSON object per line with metadata wrapper.
 */

import { mkdirSync, existsSync, appendFileSync } from "fs";
import { config } from "../config.ts";

export interface LogEntry {
  /** Timestamp */
  ts: number;
  /** Direction: 'in' = from Claude, 'out' = to Claude, 'bridge' = internal */
  dir: "in" | "out" | "bridge";
  /** The raw message */
  msg: unknown;
}

export class SessionLogger {
  private filePath: string;

  constructor(public readonly sessionId: string) {
    // Ensure log directory exists
    if (!existsSync(config.logDir)) {
      mkdirSync(config.logDir, { recursive: true });
    }

    this.filePath = `${config.logDir}/${sessionId}.ndjson`;
  }

  /** Log a message (sync for reliability) */
  log(dir: LogEntry["dir"], msg: unknown): void {
    const entry: LogEntry = {
      ts: Date.now(),
      dir,
      msg,
    };
    const line = JSON.stringify(entry) + "\n";
    appendFileSync(this.filePath, line, "utf-8");
  }

  /** Get the log file path */
  getPath(): string {
    return this.filePath;
  }

  /** Read all log entries */
  async readAll(): Promise<LogEntry[]> {
    const file = Bun.file(this.filePath);
    if (!(await file.exists())) return [];

    const text = await file.text();
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as LogEntry;
        } catch {
          return null;
        }
      })
      .filter((e): e is LogEntry => e !== null);
  }
}
