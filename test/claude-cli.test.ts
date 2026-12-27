import assert from "node:assert/strict";
import test from "node:test";

import {
  claudeCliArgs,
  claudeDeniedToolCalls,
  claudeDisallowedTools,
  claudeFailureDetail,
  claudePermissionAudit,
  claudePermissionMode
} from "../src/adapters/claude-cli.js";
import type { WorkspacePolicy } from "../src/config.js";

test("claudeFailureDetail reads JSON provider errors from stdout", () => {
  const stdout = JSON.stringify({ is_error: true, result: "Monthly spend limit reached" });
  assert.equal(claudeFailureDetail(stdout, ""), "Monthly spend limit reached");
});

test("claudeFailureDetail falls back to stderr and then raw stdout", () => {
  assert.equal(claudeFailureDetail("", "plain stderr"), "plain stderr");
  assert.equal(claudeFailureDetail("plain stdout", ""), "plain stdout");
  assert.equal(claudeFailureDetail("", ""), "no error detail returned");
});

const OPT_IN: WorkspacePolicy = { allowCommands: true, allowPublish: [] };
const ALL_DENIED = [
  "Bash(git push:*)",
  "Bash(gh pr create:*)",
  "Bash(gh pr merge:*)",
  "Bash(gh release:*)",
  "Bash(gh workflow run:*)",
  "Bash(gh api:*)",
  "Bash(npm publish:*)",
  "Bash(fly deploy:*)",
  "Bash(vercel:*)",
  "Bash(netlify deploy:*)",
  "Bash(docker push:*)",
  "Bash(cargo publish:*)",
  "Bash(twine upload:*)"
];

test("Claude keeps read-only tasks in plan mode, whatever the workspace policy", () => {
  assert.equal(claudePermissionMode("read_only"), "plan");
  assert.equal(claudePermissionMode("read_only", OPT_IN), "plan");
  assert.deepEqual(claudeDisallowedTools("read_only", OPT_IN), []);
  assert.ok(!claudeCliArgs("read_only", 5, undefined, OPT_IN).includes("--disallowedTools"));
});

test("default workspace_write is acceptEdits with no auto and no deny list", () => {
  assert.equal(claudePermissionMode("workspace_write"), "acceptEdits");
  const args = claudeCliArgs("workspace_write", 12, "sonnet");
  assert.deepEqual(args, [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--permission-mode",
    "acceptEdits",
    "--permission-prompts",
    "none",
    "--max-turns",
    "12",
    "--model",
    "sonnet"
  ]);
  assert.ok(!args.includes("auto"));
});

test("an opted-in workspace runs auto with every publish command denied, one argv element each", () => {
  assert.equal(claudePermissionMode("workspace_write", OPT_IN), "auto");
  assert.deepEqual(claudeCliArgs("workspace_write", 12, "sonnet", OPT_IN), [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--disallowedTools",
    ...ALL_DENIED,
    "--max-turns",
    "12",
    "--model",
    "sonnet"
  ]);
});

test("allowPublish removes only the named rule", () => {
  const denied = claudeDisallowedTools("workspace_write", {
    allowCommands: true,
    allowPublish: ["git push", "gh pr create"]
  });
  assert.deepEqual(denied, ALL_DENIED.filter((rule) => rule !== "Bash(git push:*)" && rule !== "Bash(gh pr create:*)"));
  assert.ok(denied.includes("Bash(gh pr merge:*)"));
  assert.ok(denied.includes("Bash(npm publish:*)"));
});

test("the deny list covers gh workflow run, docker push, cargo publish and twine upload", () => {
  const denied = claudeDisallowedTools("workspace_write", OPT_IN);
  for (const rule of [
    "Bash(gh workflow run:*)",
    "Bash(docker push:*)",
    "Bash(cargo publish:*)",
    "Bash(twine upload:*)"
  ]) {
    assert.ok(denied.includes(rule), rule);
  }
});

test("claudeDeniedToolCalls reads denials from a result and ignores non-JSON", () => {
  const stdout = JSON.stringify({
    is_error: true,
    result: "max turns",
    permission_denials: [{ tool_name: "Bash", tool_input: { command: "git push origin HEAD" } }]
  });
  assert.deepEqual(claudeDeniedToolCalls(stdout), [
    { tool: "Bash", input: '{"command":"git push origin HEAD"}' }
  ]);
  assert.deepEqual(claudeDeniedToolCalls("not json"), []);
  assert.deepEqual(claudeDeniedToolCalls(JSON.stringify({ result: "ok" })), []);
});

test("audit record reports mode, allowed publish and deny list", () => {
  assert.deepEqual(claudePermissionAudit("workspace_write"), {
    permissionMode: "acceptEdits",
    allowCommands: false,
    allowedPublish: [],
    disallowedTools: []
  });
  const audit = claudePermissionAudit("workspace_write", { allowCommands: true, allowPublish: ["git push"] });
  assert.equal(audit.permissionMode, "auto");
  assert.deepEqual(audit.allowedPublish, ["git push"]);
  assert.equal(audit.disallowedTools.length, ALL_DENIED.length - 1);
});
