import type { WorkspacePolicy } from "./config.js";

export const AGENT_NAMES = ["claude", "codex"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

export const SOURCE_AGENTS = ["claude", "codex", "chatgpt", "human", "unknown"] as const;
export type SourceAgent = (typeof SOURCE_AGENTS)[number];

export const TASK_MODES = ["read_only", "workspace_write"] as const;
export type TaskMode = (typeof TASK_MODES)[number];

export const TASK_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled"
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface DelegatedTaskInput {
  targetAgent: AgentName;
  sourceAgent: SourceAgent;
  task: string;
  workspace?: string;
  mode?: TaskMode;
  context?: string;
  successCriteria?: string[];
  parentTaskId?: string;
  metadata?: Record<string, string>;
}

/** What the worker was allowed to do, recorded so a push or deploy shows up in queue review. */
export interface TaskAudit {
  permissionMode: string;
  allowCommands: boolean;
  allowedPublish: string[];
  disallowedTools: string[];
  /** Tool calls the worker attempted that were denied (the JSON result lists denials only, not allowed calls). */
  deniedToolCalls?: { tool: string; input: string }[];
}

/** An adapter failure that still carries what the worker tried before it failed. */
export class AgentRunError extends Error {
  public constructor(
    message: string,
    public readonly deniedToolCalls: { tool: string; input: string }[] = []
  ) {
    super(message);
    this.name = "AgentRunError";
  }
}

export interface BridgeTask {
  id: string;
  targetAgent: AgentName;
  sourceAgent: SourceAgent;
  task: string;
  workspace: string;
  mode: TaskMode;
  context?: string;
  successCriteria: string[];
  parentTaskId?: string;
  delegationDepth: number;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: string;
  error?: string;
  audit?: TaskAudit;
  metadata: Record<string, string>;
}

export interface AgentRunRequest {
  task: BridgeTask;
  workspacePath: string;
  workspacePolicy?: WorkspacePolicy;
  prompt: string;
  signal: AbortSignal;
}

export interface AgentRunResult {
  output: string;
  metadata?: Record<string, string | number | boolean>;
  deniedToolCalls?: { tool: string; input: string }[];
}

export interface WorkerAvailability {
  installed: boolean;
  commandFound: boolean;
  executablePath?: string;
  readiness: "unknown";
  providerCheck: "not performed";
  detail: string;
}
export interface AgentAdapter {
  readonly name: AgentName;
  readonly kind: string;
  isAvailable(): Promise<WorkerAvailability>;
  /** Optional: what permissions this adapter will give the worker for this request. */
  permissionAudit?(request: AgentRunRequest): TaskAudit;
  run(request: AgentRunRequest): Promise<AgentRunResult>;
}
