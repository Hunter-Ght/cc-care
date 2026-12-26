# Cindy ACP developer example (not installed)

This is a small schema-v3 harness example, not a production plugin or a replacement
for the existing customized Cindy integration. The plugin is deliberately
local-only. It launches the separate CC Care ACP gateway and does not choose
accounts, configure provider credentials, expose remote workspaces or advertise
any model/permission features on behalf of the actual agent.

## Developer setup (disposable workspace only)

1. Make a copy of this directory for the test. Do not use a running CC Care
   profile, `~/.cac`, a personal workspace or a live provider session.
2. Copy `config.example.json` to `config.local.json` in the **copied plugin**.
   Edit its absolute paths to an installed Node executable, the checkout's new
   `bin/cc-care-acp.cjs`, an explicitly trusted **test ACP executable**, and an
   empty disposable workspace. Optional `agentArgs` is a literal argument array;
   never put secrets there. No auto-discovery, shell command interpolation, or
   automatic fallback is performed. Alternatively copy
   `config.adapter.example.json` to `config.local.json` to use an explicit
   trusted adapter and synthetic Claude executable. These are mutually exclusive
   routes: provide either `agent` or both `adapter` and `claudeExecutable`,
   never a mixture or an incomplete pair. Both files must be executable.
3. The raw stdio entry runs the gateway in this form:
   `node /absolute/cc-care/bin/cc-care-acp.cjs --mode restricted-v1 --agent /absolute/trusted/test-agent --workspace /absolute/scratch -- [args]`.
   For the adapter route the entry passes
   `--adapter /absolute/trusted/adapter --claude-executable /absolute/trusted/synthetic-claude`
   in place of `--agent ...`. The gateway passes only the explicit resolved
   executable path through `CLAUDE_CODE_EXECUTABLE`; no inherited credentials
   or profile discovery. `agentArgs` applies to either selected executable.
   Use a synthetic agent, not a live account, until integration tests and
   security review are complete.
4. If a compatible Cindy development client supports direct local plugin
   loading, load the **copy** using its documented developer-plugin workflow.
   Review the execution-engine permission before approving. This was not
   performed on the user's machine.
5. The resident page asks the worker whether the explicit configuration is
   present and valid and publishes only that availability; it does not launch
   the agent during discovery. Selection launches the harness. The ACP server
   supplies its own actual capabilities and model list, if any.
   The current example accepts ordinary local launches only. It uses the restricted v1 protocol broker: session/new, prompt, cancel, updates and permission exchange; reviewed model-related select options; no session resume, MCP server injection, filesystem/terminal callback methods or unreviewed protocol extensions. An unexpected method or message closes the connection; if Cindy requests an unsupported capability, it will not work in this preview. Any launch flags,
   including remote, guest or custom account options, are refused.

The restricted gateway validates initial and session working directories, session ownership, and the approved protocol subset; it denies client file and terminal callbacks. The trusted agent and client must still enforce their own operating-system and tool execution boundaries. Environment filtering is not an OS sandbox. The restricted broker exposes only reviewed, explicitly advertised model, effort, speed and context-size selections, not account or permission controls. No real provider
account, session import, reverse proxy, quota handling, remote sharing,
or end-to-end Cindy GUI test is included. The version floor is a conservative
target for developer investigation rather than a verified minimum. A compatible
Cindy host and an isolated macOS test will be required before release.

## Public references

- Cindy's official harness contract: [plugin-harnesses.md](https://github.com/makecindy/cindy/blob/5703027da876b87484cb7f8fc37086b9fae8e332/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-harnesses.md)
- Official example: [dsh-acp](https://github.com/makecindy/cindy-official-plugins/tree/d2c91614b7acbc68b73b271bd0a6551d997e3644/dsh-acp)
- Official plugin authoring checklist: [plugin-authoring.md](https://github.com/makecindy/cindy-official-plugins/blob/d2c91614b7acbc68b73b271bd0a6551d997e3644/docs/plugin-authoring.md)

Implementation is original; no source from the examples was copied.
