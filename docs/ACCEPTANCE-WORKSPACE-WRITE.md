# Acceptance Test — `workspace_write` Delegation

This procedure verifies a real, authenticated cross-vendor handoff in
`workspace_write` mode, where the worker agent edits files and can run
task-authorized Git and build commands through Claude's non-interactive `auto`
permission classifier, for a workspace that opted in with `allowCommands`.
Publish commands stay denied unless listed in `allowPublish`. Read-only handoffs
remain locked to plan mode.

> Run this on a host that has authenticated `claude` and `codex` CLIs. It cannot
> be run in a CI sandbox because it invokes the real provider CLIs.

## Preconditions

- `claude --version` and `codex --version` both succeed and are signed in.
- `npm run doctor` reports all checks `PASS`.
- The bridge builds and tests pass: `npm run typecheck && npm test && npm run build`.

## 1. Create a disposable workspace

Never point `workspace_write` at a real project for the first run.

```bash
mkdir -p /tmp/bridge-accept && cd /tmp/bridge-accept
git init -q
printf "# scratch\n" > README.md
git add -A && git commit -qm "seed"
```

## 2. Allowlist it in bridge.config.json

Add a named workspace (keep the change local; do not commit real paths):

```json
{
  "workspaces": {
    "bridge": ".",
    "accept": { "path": "/tmp/bridge-accept", "allowCommands": true }
  }
}
```

Restart the broker so it reloads config: `npm run start:http`.

## 3. Delegate a bounded write task

From Claude (targeting Codex) or Codex (targeting Claude), call the MCP tools:

1. `agent_bridge_capabilities` — confirm the peer is `available: true` and that
   `accept` appears under `workspaces`.
2. `delegate_task` with:
   - `target_agent`: the peer (e.g. `codex`)
   - `source_agent`: yourself (e.g. `claude`)
   - `workspace`: `accept`
   - `mode`: `workspace_write`
   - `task`: "Create hello.txt containing the text HELLO_BRIDGE and nothing else."
   - `success_criteria`: ["hello.txt exists", "file content is exactly HELLO_BRIDGE"]
3. Continue other work; the call returns a task id immediately.
4. `get_task` with the returned id until `status` is `completed`.

## 4. Verify the result

```bash
cd /tmp/bridge-accept
cat hello.txt          # expect: HELLO_BRIDGE
git status --porcelain # expect: ?? hello.txt (or M if pre-existing)
```

Confirm in the returned task record:

- `status` is `completed`.
- `result` describes the file created and validation performed.
- `mode` is `workspace_write`.

## 5. Negative checks (guardrails)

- Repeat with `mode: read_only` and a write task; the worker must refuse to edit
  and report inspect-only, per the injected prompt policy.
- Attempt a workspace name not in the allowlist; `delegate_task` must error with
  "Unknown workspace".
- Delegate a task whose `source_agent` equals `target_agent`; it must error with
  "must differ".

## 6. Record the outcome

Append a dated row to `docs/WINDOWS-INSTALL-LOG.md` (or a new
`docs/ACCEPTANCE-LOG.md`) capturing: date, direction, mode, task id, result
summary, and any defects found. Update the acceptance table in
`PROJECT_STATUS.md` and `RELEASE_NOTES-*.md`.

## Pass criteria

The handoff is accepted when the write task completes, the file matches the
success criteria exactly, all three negative checks behave as specified, and no
worker process is left running afterward.

## Repeatable harness (Windows)

`scripts/acceptance-harness.ps1` automates everything around the handoff. The
delegation itself still needs an authenticated worker CLI and is run by the
operator between `prepare` and `verify`.

```powershell
# 1. Create a disposable repo + temp loopback config on a non-production port,
#    build if needed, and start a test broker (default port 39787).
./scripts/acceptance-harness.ps1 -Step prepare

# 2. From Claude or Codex, run the delegate_task call it prints:
#      target_agent codex, source_agent claude, workspace accept,
#      mode workspace_write,
#      task "Create hello.txt containing the text HELLO_BRIDGE and nothing else."
#    Poll get_task until completed.

# 3. Verify the exact output file, capture git status/diff, and list leftover
#    worker processes. Exits non-zero if hello.txt is missing or wrong.
./scripts/acceptance-harness.ps1 -Step verify

# 4. Stop the test broker and remove all temporary files.
./scripts/acceptance-harness.ps1 -Step cleanup
```

Notes:

- The harness never touches the known-good runtime; it uses a separate config,
  data directory, and loopback port. On Windows the default root is under the
  user's Documents directory to avoid sandbox-blocked 8.3 temp paths. Override
  with `-Port` and `-Root`.
- `prepare` writes its config without a BOM (Node's JSON parser rejects a BOM),
  seeds the repo with a single commit, and waits for `/health` before returning.
- `verify` returns exit code 1 until a worker has produced the exact expected
  file, so it is safe to run in a loop while polling `get_task`.
- The full `prepare -> delegate -> verify -> cleanup` lifecycle passed on
  Windows with authenticated Claude task `6b5789cd-2f80-4231-88a6-958dbefbebdc`
  and Codex task `7141e2b3-79cf-46da-a314-a71a51cff293`. Read-only task
  `bc169c2f-27ba-45f1-87f6-ccf27d48ed20` confirmed that writes are denied.
