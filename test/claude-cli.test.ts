import assert from "node:assert/strict";
import test from "node:test";

import { claudeCliArgs, claudeFailureDetail, claudePermissionMode } from "../src/adapters/claude-cli.js";

test("claudeFailureDetail reads JSON provider errors from stdout", () => {
  const stdout = JSON.stringify({ is_error: true, result: "Monthly spend limit reached" });
  assert.equal(claudeFailureDetail(stdout, ""), "Monthly spend limit reached");
});

test("claudeFailureDetail falls back to stderr and then raw stdout", () => {
  assert.equal(claudeFailureDetail("", "plain stderr"), "plain stderr");
  assert.equal(claudeFailureDetail("plain stdout", ""), "plain stdout");
  assert.equal(claudeFailureDetail("", ""), "no error detail returned");
});

test("Claude keeps read-only tasks in plan mode", () => {
  assert.equal(claudePermissionMode("read_only"), "plan");
});

test("Claude runs workspace-write tasks with the non-interactive auto classifier", () => {
  assert.equal(claudePermissionMode("workspace_write"), "auto");
});

test("Claude disables invisible approval prompts for background workspace-write tasks", () => {
  assert.deepEqual(claudeCliArgs("workspace_write", 12, "sonnet"), [
    "-p",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--max-turns",
    "12",
    "--model",
    "sonnet"
  ]);
});
