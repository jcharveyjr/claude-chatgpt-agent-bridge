import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentName } from "./types.js";

export interface AgentConfig {
  adapter: "claude-cli" | "codex-cli" | "mock";
  command: string;
  enabled: boolean;
  timeoutMs: number;
  maxTurns?: number;
  model?: string;
}

/**
 * Publish-class commands a command-enabled workspace may re-allow one by one.
 * Anything not in this list cannot be allowed through config.
 */
export const PUBLISH_COMMANDS = [
  "git push",
  "gh pr create",
  "gh pr merge",
  "gh release",
  "gh workflow run",
  "gh api",
  "npm publish",
  "fly deploy",
  "vercel",
  "netlify deploy",
  "docker push",
  "cargo publish",
  "twine upload"
] as const;
export type PublishCommand = (typeof PUBLISH_COMMANDS)[number];

export interface WorkspacePolicy {
  /** When false (default) workspace_write runs in acceptEdits: file edits only, shell commands denied. */
  allowCommands: boolean;
  /** Publish-class commands removed from the deny list for this workspace. */
  allowPublish: PublishCommand[];
}

export const DEFAULT_WORKSPACE_POLICY: WorkspacePolicy = { allowCommands: false, allowPublish: [] };

export type RawWorkspaceEntry =
  | string
  | { path: string; allowCommands?: boolean; allowPublish?: string[] };

export interface BridgeConfig {
  configPath: string;
  projectRoot: string;
  dataDirectory: string;
  defaultWorkspace: string;
  maxDelegationDepth: number;
  maxTaskCharacters: number;
  retention: {
    maxCompletedTasks: number;
    maxTaskAgeDays: number;
    maxLogSizeBytes: number;
    maxLogFiles: number;
  };
  workspaces: Record<string, string>;
  /** Per-workspace command policy, keyed like `workspaces`. Look up with workspacePolicy(). */
  workspacePolicies: Record<string, WorkspacePolicy>;
  agents: Record<AgentName, AgentConfig>;
  http: {
    host: string;
    port: number;
    allowedOrigins: string[];
    publicUrl?: string;
    oauth?: {
      issuer: string;
      audience: string;
      jwksUrl: string;
      requiredScopes: string[];
    };
  };
}

interface RawBridgeConfig {
  dataDirectory?: string;
  defaultWorkspace?: string;
  maxDelegationDepth?: number;
  maxTaskCharacters?: number;
  retention?: Partial<BridgeConfig["retention"]>;
  workspaces?: Record<string, RawWorkspaceEntry>;
  agents?: Partial<Record<AgentName, Partial<AgentConfig>>>;
  http?: Partial<BridgeConfig["http"]>;
}

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const fallbackProjectRoot = resolve(moduleDirectory, "..");

const defaultAgents: Record<AgentName, AgentConfig> = {
  claude: {
    adapter: "claude-cli",
    command: "claude",
    enabled: true,
    timeoutMs: 1_800_000,
    maxTurns: 30
  },
  codex: {
    adapter: "codex-cli",
    command: "codex",
    enabled: true,
    timeoutMs: 1_800_000
  }
};

const WORKSPACE_ENTRY_KEYS = new Set(["path", "allowCommands", "allowPublish"]);

function parseWorkspaceEntry(
  name: string,
  entry: unknown
): { path: string; policy: WorkspacePolicy } {
  if (typeof entry === "string") {
    return { path: entry, policy: { ...DEFAULT_WORKSPACE_POLICY, allowPublish: [] } };
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    throw new Error(`workspace '${name}' must be a path string or an object with a path`);
  }
  const record = entry as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!WORKSPACE_ENTRY_KEYS.has(key)) {
      throw new Error(`workspace '${name}' has unknown key '${key}'`);
    }
  }
  if (typeof record.path !== "string" || !record.path) {
    throw new Error(`workspace '${name}' needs a non-empty string path`);
  }
  if (record.allowCommands !== undefined && typeof record.allowCommands !== "boolean") {
    throw new Error(`workspace '${name}' allowCommands must be true or false`);
  }
  const allowCommands = record.allowCommands === true;
  let allowPublish: PublishCommand[] = [];
  if (record.allowPublish !== undefined) {
    if (!Array.isArray(record.allowPublish)) {
      throw new Error(`workspace '${name}' allowPublish must be an array`);
    }
    for (const value of record.allowPublish) {
      if (typeof value !== "string" || !(PUBLISH_COMMANDS as readonly string[]).includes(value)) {
        throw new Error(
          `workspace '${name}' allowPublish value ${JSON.stringify(value)} is not allowed. Allowed: ${PUBLISH_COMMANDS.join(", ")}`
        );
      }
    }
    allowPublish = [...new Set(record.allowPublish as PublishCommand[])];
    if (allowPublish.length > 0 && !allowCommands) {
      throw new Error(`workspace '${name}' allowPublish requires allowCommands: true`);
    }
  }
  return { path: record.path, policy: { allowCommands, allowPublish } };
}

export function workspacePolicy(config: Pick<BridgeConfig, "workspacePolicies">, name: string): WorkspacePolicy {
  return config.workspacePolicies[name] ?? DEFAULT_WORKSPACE_POLICY;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function loadConfig(explicitPath?: string): Promise<BridgeConfig> {
  const requestedPath = explicitPath ?? process.env.AGENT_BRIDGE_CONFIG ?? "bridge.config.json";
  const absolutePath = resolve(requestedPath);
  const hasConfig = await fileExists(absolutePath);
  const raw: RawBridgeConfig = hasConfig
    ? (JSON.parse(await readFile(absolutePath, "utf8")) as RawBridgeConfig)
    : {};
  const projectRoot = hasConfig ? dirname(absolutePath) : fallbackProjectRoot;

  const rawWorkspaces = raw.workspaces ?? { bridge: "." };
  const parsedWorkspaces = Object.entries(rawWorkspaces).map(
    ([name, entry]) => [name, parseWorkspaceEntry(name, entry)] as const
  );
  const workspaces: Record<string, string> = Object.fromEntries(
    parsedWorkspaces.map(([name, { path }]) => [
      name,
      isAbsolute(path) ? resolve(path) : resolve(projectRoot, path)
    ])
  );
  const workspacePolicies: Record<string, WorkspacePolicy> = Object.fromEntries(
    parsedWorkspaces.map(([name, { policy }]) => [name, policy])
  );

  const defaultWorkspace = raw.defaultWorkspace ?? Object.keys(workspaces)[0] ?? "bridge";
  if (!(defaultWorkspace in workspaces)) {
    throw new Error(`defaultWorkspace '${defaultWorkspace}' is not present in workspaces`);
  }

  const agents = Object.fromEntries(
    (Object.keys(defaultAgents) as AgentName[]).map((name) => [
      name,
      { ...defaultAgents[name], ...(raw.agents?.[name] ?? {}) }
    ])
  ) as Record<AgentName, AgentConfig>;

  const host = process.env.AGENT_BRIDGE_HOST ?? raw.http?.host ?? "127.0.0.1";
  const port = Number(process.env.AGENT_BRIDGE_PORT ?? raw.http?.port ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid HTTP port: ${String(port)}`);
  }

  const allowedOrigins = process.env.AGENT_BRIDGE_ALLOWED_ORIGINS
    ? process.env.AGENT_BRIDGE_ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean)
    : (raw.http?.allowedOrigins ?? ["https://chatgpt.com", "https://claude.ai"]);

  const oauthIssuer = process.env.AGENT_BRIDGE_OAUTH_ISSUER ?? raw.http?.oauth?.issuer;
  const oauthAudience = process.env.AGENT_BRIDGE_OAUTH_AUDIENCE ?? raw.http?.oauth?.audience;
  const oauthJwksUrl = process.env.AGENT_BRIDGE_OAUTH_JWKS_URL ?? raw.http?.oauth?.jwksUrl;
  const oauthRequiredScopes = process.env.AGENT_BRIDGE_OAUTH_SCOPES
    ? process.env.AGENT_BRIDGE_OAUTH_SCOPES.split(",").map((value) => value.trim()).filter(Boolean)
    : (raw.http?.oauth?.requiredScopes ?? ["agent_bridge:delegate"]);
  const oauthParts = [oauthIssuer, oauthAudience, oauthJwksUrl].filter(Boolean);
  if (oauthParts.length !== 0 && oauthParts.length !== 3) {
    throw new Error("OAuth mode requires issuer, audience, and jwksUrl");
  }
  const publicUrl = process.env.AGENT_BRIDGE_PUBLIC_URL ?? raw.http?.publicUrl;

  return {
    configPath: absolutePath,
    projectRoot,
    dataDirectory: resolve(projectRoot, raw.dataDirectory ?? ".agent-bridge"),
    defaultWorkspace,
    maxDelegationDepth: raw.maxDelegationDepth ?? 2,
    maxTaskCharacters: raw.maxTaskCharacters ?? 50_000,
    retention: {
      maxCompletedTasks: raw.retention?.maxCompletedTasks ?? 500,
      maxTaskAgeDays: raw.retention?.maxTaskAgeDays ?? 30,
      maxLogSizeBytes: raw.retention?.maxLogSizeBytes ?? 5_000_000,
      maxLogFiles: raw.retention?.maxLogFiles ?? 5
    },
    workspaces,
    workspacePolicies,
    agents,
    http: {
      host,
      port,
      allowedOrigins,
      ...(publicUrl ? { publicUrl: publicUrl.replace(/\/$/, "") } : {}),
      ...(oauthIssuer && oauthAudience && oauthJwksUrl ? {
        oauth: {
          issuer: oauthIssuer,
          audience: oauthAudience,
          jwksUrl: oauthJwksUrl,
          requiredScopes: oauthRequiredScopes
        }
      } : {})
    }
  };
}

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}
