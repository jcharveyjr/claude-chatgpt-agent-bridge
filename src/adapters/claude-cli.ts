import { DEFAULT_WORKSPACE_POLICY, PUBLISH_COMMANDS } from "../config.js";
import type { AgentConfig, WorkspacePolicy } from "../config.js";
import { AgentRunError } from "../types.js";
import type {
  AgentAdapter,
  AgentRunRequest,
  AgentRunResult,
  TaskAudit,
  WorkerAvailability
} from "../types.js";
import { findCommand, runCommand, workerEnvironment } from "./command.js";

interface ClaudeJsonResult {
  result?: string;
  is_error?: boolean;
  session_id?: string;
  total_cost_usd?: number;
  permission_denials?: { tool_name?: string; tool_input?: unknown }[];
}

export type ClaudePermissionMode = "plan" | "acceptEdits" | "auto";

/** read_only is always plan. workspace_write is acceptEdits unless the workspace opted in to commands. */
export function claudePermissionMode(
  mode: AgentRunRequest["task"]["mode"],
  policy: WorkspacePolicy = DEFAULT_WORKSPACE_POLICY
): ClaudePermissionMode {
  if (mode === "read_only") return "plan";
  return policy.allowCommands ? "auto" : "acceptEdits";
}

/** Deny rules for a command-enabled workspace: every publish command minus the workspace's allowPublish entries. */
export function claudeDisallowedTools(
  mode: AgentRunRequest["task"]["mode"],
  policy: WorkspacePolicy = DEFAULT_WORKSPACE_POLICY
): string[] {
  if (claudePermissionMode(mode, policy) !== "auto") return [];
  return PUBLISH_COMMANDS.filter((command) => !policy.allowPublish.includes(command)).map(
    (command) => `Bash(${command}:*)`
  );
}

export function claudePermissionAudit(
  mode: AgentRunRequest["task"]["mode"],
  policy: WorkspacePolicy = DEFAULT_WORKSPACE_POLICY
): TaskAudit {
  const permissionMode = claudePermissionMode(mode, policy);
  return {
    permissionMode,
    allowCommands: permissionMode === "auto",
    allowedPublish: permissionMode === "auto" ? [...policy.allowPublish] : [],
    disallowedTools: claudeDisallowedTools(mode, policy)
  };
}

export function claudeCliArgs(
  mode: AgentRunRequest["task"]["mode"],
  maxTurns = 30,
  model?: string,
  policy: WorkspacePolicy = DEFAULT_WORKSPACE_POLICY
): string[] {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--permission-mode",
    claudePermissionMode(mode, policy),
    "--permission-prompts",
    "none"
  ];
  const denied = claudeDisallowedTools(mode, policy);
  // --disallowedTools is variadic; each rule is its own argv element and the next flag ends the list.
  if (denied.length > 0) args.push("--disallowedTools", ...denied);
  args.push("--max-turns", String(maxTurns));
  if (model) args.push("--model", model);
  return args;
}

/** Denied tool calls from a Claude JSON result; empty when stdout is not a result object. */
export function claudeDeniedToolCalls(stdout: string): { tool: string; input: string }[] {
  let parsed: ClaudeJsonResult;
  try {
    parsed = JSON.parse(stdout) as ClaudeJsonResult;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed?.permission_denials)) return [];
  return parsed.permission_denials.slice(0, 50).map((denial) => ({
    tool: String(denial?.tool_name ?? "unknown"),
    input: JSON.stringify(denial?.tool_input ?? null).slice(0, 300)
  }));
}

export function claudeFailureDetail(stdout: string, stderr: string): string {
  try {
    const parsed = JSON.parse(stdout) as ClaudeJsonResult;
    if (parsed.result?.trim()) return parsed.result.trim();
  } catch {
    // Fall through to the raw process output.
  }
  return stderr.trim() || stdout.trim().slice(0, 500) || "no error detail returned";
}

export class ClaudeCliAdapter implements AgentAdapter {
  public readonly name = "claude" as const;
  public readonly kind = "claude-cli";

  public constructor(private readonly config: AgentConfig) {}

  public async isAvailable(): Promise<WorkerAvailability> {
    if (!this.config.enabled) {
      return {
        installed: false,
        commandFound: false,
        readiness: "unknown",
        providerCheck: "not performed",
        detail: "disabled in configuration"
      };
    }
    const executable = await findCommand(this.config.command);
    if (!executable) {
      return {
        installed: false,
        commandFound: false,
        readiness: "unknown",
        providerCheck: "not performed",
        detail: `command '${this.config.command}' was not found in PATH`
      };
    }
    return {
      installed: true,
      commandFound: true,
      executablePath: executable,
      readiness: "unknown",
      providerCheck: "not performed",
      detail: `found at ${executable}; readiness not verified (no auth/quota check performed)`
    };
  }

  public permissionAudit(request: AgentRunRequest): TaskAudit {
    return claudePermissionAudit(request.task.mode, request.workspacePolicy);
  }

  public async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const args = claudeCliArgs(
      request.task.mode,
      this.config.maxTurns ?? 30,
      this.config.model,
      request.workspacePolicy
    );

    const completed = await runCommand({
      command: this.config.command,
      args,
      cwd: request.workspacePath,
      input: request.prompt,
      signal: request.signal,
      timeoutMs: this.config.timeoutMs,
      env: workerEnvironment("claude")
    });
    if (completed.exitCode !== 0) {
      throw new AgentRunError(
        `Claude Code exited with ${completed.exitCode}: ${claudeFailureDetail(completed.stdout, completed.stderr)}`,
        claudeDeniedToolCalls(completed.stdout)
      );
    }

    let parsed: ClaudeJsonResult;
    try {
      parsed = JSON.parse(completed.stdout) as ClaudeJsonResult;
    } catch {
      throw new Error(`Claude Code returned invalid JSON: ${completed.stdout.slice(0, 500)}`);
    }
    const deniedToolCalls = claudeDeniedToolCalls(completed.stdout);
    if (parsed.is_error) {
      throw new AgentRunError(parsed.result ?? "Claude Code reported an error.", deniedToolCalls);
    }
    return {
      ...(deniedToolCalls.length > 0 ? { deniedToolCalls } : {}),
      output: parsed.result?.trim() || "Claude Code completed without a text result.",
      metadata: {
        ...(parsed.session_id ? { sessionId: parsed.session_id } : {}),
        ...(parsed.total_cost_usd !== undefined ? { totalCostUsd: parsed.total_cost_usd } : {})
      }
    };
  }
}
