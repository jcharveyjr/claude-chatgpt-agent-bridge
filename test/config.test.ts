import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { loadConfig, workspacePolicy } from "../src/config.js";

async function configWith(workspaces: unknown) {
  const root = await mkdtemp(join(tmpdir(), "agent-bridge-config-"));
  const path = join(root, "bridge.config.json");
  await writeFile(path, JSON.stringify({ workspaces }), "utf8");
  return { root, path };
}

test("string workspace entries still load, with commands off", async () => {
  const { root, path } = await configWith({ a: "." });
  const config = await loadConfig(path);
  assert.equal(config.workspaces.a, resolve(root));
  assert.deepEqual(workspacePolicy(config, "a"), { allowCommands: false, allowPublish: [] });
});

test("object workspace entries load with their policy and keep workspaces[name] a path", async () => {
  const { root, path } = await configWith({
    a: { path: ".", allowCommands: true, allowPublish: ["git push", "gh pr create"] },
    b: { path: "sub" }
  });
  const config = await loadConfig(path);
  assert.equal(config.workspaces.a, resolve(root));
  assert.equal(config.workspaces.b, resolve(root, "sub"));
  assert.deepEqual(workspacePolicy(config, "a"), {
    allowCommands: true,
    allowPublish: ["git push", "gh pr create"]
  });
  assert.deepEqual(workspacePolicy(config, "b"), { allowCommands: false, allowPublish: [] });
});

test("bad allowPublish value throws", async () => {
  const { path } = await configWith({ a: { path: ".", allowCommands: true, allowPublish: ["rm -rf"] } });
  await assert.rejects(loadConfig(path), /allowPublish value "rm -rf" is not allowed/);
});

test("unknown keys, allowPublish without allowCommands, and bad types throw", async () => {
  await assert.rejects(loadConfig((await configWith({ a: { path: ".", allowAll: true } })).path), /unknown key 'allowAll'/);
  await assert.rejects(
    loadConfig((await configWith({ a: { path: ".", allowPublish: ["git push"] } })).path),
    /requires allowCommands/
  );
  await assert.rejects(loadConfig((await configWith({ a: { path: ".", allowCommands: "yes" } })).path), /allowCommands must be/);
  await assert.rejects(loadConfig((await configWith({ a: { allowCommands: true } })).path), /non-empty string path/);
  await assert.rejects(loadConfig((await configWith({ a: 5 })).path), /path string or an object/);
});
