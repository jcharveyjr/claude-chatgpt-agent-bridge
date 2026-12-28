# Security

## Non-Negotiable Rules

1. Do not place ChatGPT cookies, Claude cookies, browser session tokens, or long-lived secrets in `bridge.config.json`, skill files, prompts, or task context.
2. Keep `bridge.config.json`, `.env`, and `.agent-bridge/` out of version control.
3. Use named workspace allowlists. Do not expose arbitrary filesystem paths as tool input.
4. Bind to `127.0.0.1` for local use.
5. Do not expose HTTP publicly without HTTPS and either OAuth/JWT validation or a high-entropy bearer token.
6. Use OAuth for ChatGPT Work or Claude Cowork. Treat the static token mode as a local or tightly controlled administrative option.
7. Run the bridge under a dedicated operating-system account with access only to the required project folders.
8. Keep `maxDelegationDepth` low. The default of two prevents uncontrolled cross-agent loops.
9. Start with `read_only`; use `workspace_write` only when the peer must edit files or run task-authorized Git, build, test, deployment, or pull-request commands. Claude runs `workspace_write` tasks in `acceptEdits` by default: file edits are allowed and shell commands are denied. A workspace must opt in with `"allowCommands": true` before Claude runs it with the non-interactive `auto` classifier. The classifier trusts the delegated task text, so a prompt-injected peer could ask for a push or deploy and have it treated as the user's own request. For that reason an opted-in workspace denies a fixed list of publish command prefixes (`git push`, `gh pr create`, `gh pr merge`, `gh release`, `gh workflow run`, `gh api`, `npm publish`, `fly deploy`, `vercel`, `netlify deploy`, `docker push`, `cargo publish`, `twine upload`) through `--disallowedTools`, unless that workspace lists the command in `allowPublish`. These are prefix rules, not a sandbox: other forms (`git -C . push`, `git -c k=v push`, a script that pushes, `curl` to a provider API) can get through. Treat the deny list as a speed bump for a prompt-injected peer, and enable commands only on workspaces where that residual risk is acceptable. The `allowCommands` opt-in and the deny list apply to the Claude worker only. The Codex worker runs `workspace_write` with its own `--sandbox workspace-write`, which can run commands inside that sandbox; the bridge does not add a deny list there. Enable commands only on workspaces you would let an injected peer build and test in, and add `allowPublish` entries one at a time.
10. Each task record stores the delegated task text and an `audit` block: the permission mode, whether commands were allowed, the allowed publish commands, the deny list, and any tool calls the worker attempted that were denied. Claude's JSON result lists denied calls only, not every allowed call, so a push you allowed through `allowPublish` is visible as a permission entry plus the task text, not as a tool-call log.
11. Review queued and completed tasks because task text and results may contain sensitive project information.

## OAuth Mode

Agent Bridge acts as an OAuth protected resource, not as the authorization server. Configure a trusted OAuth provider that issues JWT access tokens, then set:

- `AGENT_BRIDGE_PUBLIC_URL`
- `AGENT_BRIDGE_OAUTH_ISSUER`
- `AGENT_BRIDGE_OAUTH_AUDIENCE`
- `AGENT_BRIDGE_OAUTH_JWKS_URL`
- `AGENT_BRIDGE_OAUTH_SCOPES`

The server publishes protected-resource metadata at `/.well-known/oauth-protected-resource/mcp`, validates JWT signature, issuer, audience, and required scopes, and advertises the metadata URL on unauthorized responses.

## Worker Isolation

The Claude worker does not inherit OpenAI or Codex API-key environment variables. The Codex worker does not inherit the Anthropic API key. Neither worker inherits `AGENT_BRIDGE_TOKEN`. This reduces accidental cross-provider credential exposure, but it is not a substitute for a dedicated host account and least-privilege filesystem permissions.

## Actions Requiring Independent Approval

Delegation does not authorize publishing, sending messages, purchases, deployments, permission changes, destructive operations, or access outside configured workspaces. Each worker runtime must still enforce its own sandbox and approval policy.
