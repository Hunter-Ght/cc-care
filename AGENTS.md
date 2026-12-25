# CC Care — Development & Security Rules

> **Doc hygiene**: Keep this file focused on **durable, cross-version rules and architecture invariants**. Put version release notes in [CHANGELOG.md](CHANGELOG.md), feature designs in [docs/](docs/README.md), and verification evidence in [docs/verification/README.md](docs/verification/README.md). Historical per-version notes (0.11–0.37) are archived in [docs/archive/AGENTS-version-history.md](docs/archive/AGENTS-version-history.md).

Start with [README.md](README.md), [docs/README.md](docs/README.md), and [scripts/AGENTS.md](scripts/AGENTS.md) (for packaging/Node bundling). CC Care is an open-source (GNU GPL v3.0) desktop & CLI project (derived from cac 1.5.7 with an independent Guard core and built-in Apple Virtualization container isolation). Use `bin/cac.cjs` (or the npm `cac` entry), never legacy commands, for managed profiles.

---

## 1. Core Architecture

- `runtime/config.cjs` & `local-data-fs.cjs`: versioned per-environment profiles, private atomic files (`fsync` file + parent dir).
- `runtime/net.cjs` & `private-engine.cjs`: HTTP/HTTPS/SOCKS CONNECT, Mihomo controller API, TLS exit & region probes.
- `runtime/guard.cjs` & `protection-monitor.cjs`: blocked-on-start state machine, live chain correlation, freshness expiry, active connection cleanup, continuous tamper latching.
- `runtime/launch.cjs`, `desktop-*.cjs`, `backend-migration.cjs`, `orca-integration.cjs`: pinned environment leases, VSCode/CLI/Orca/Cindy launcher (`bin/claude` & `~/.cac/bin/claude-active`), safe confirmed backend migration, stdio/signals.
- `runtime/strict-container.cjs`, `container-cli.cjs`, `vz-runtime.cjs`, `docker-engine-client.cjs`, `vz-docker-cli.cjs`, `guest-identity.cjs`, `host-exec-files.cjs`, `container-login.cjs`, `container-ide-bridge.cjs`, `container-host-bridge.cjs`, `container-mcp-proxy.cjs`: isolated Linux container backend (including built-in Apple Virtualization `embedded-vz` via `macos/VZHelper.swift`), outside-image Linux Claude binary store, natural per-env identity, auto-exec file protection, OAuth callback bridge, authenticated VSCode IDE bridge, and controlled host exec bridge.
- `runtime/privacy.cjs`, `privacy-hook.cjs`, `vscode*.cjs`, `browser.cjs`: native per-binary attestation, sealed local VSCode host, and dedicated Firefox login/web browser.
- `runtime/network-policy.cjs`, `dns-check.cjs`, `system-network.cjs`, `private-route.cjs`, `manual-nodes.cjs`: DNS/IPv6 policy, explicit two-hop routes & first-hop transit pools, static proxy import (`IP:port:user:pass`), node diagnostics.
- `runtime/deploy.cjs`, `release.cjs`, `platform/support.cjs`, `platform/posix.cjs`: versioned snapshots, ownership-aware rollback, launchd / Windows platform gates.
- `macos/`: native SwiftUI app (`CC Care.app`, single open-source edition).

---

## 2. Non-Negotiable Security & Isolation Invariants

### Identity, Routing & Fail-Closed
- **Fail-closed on identity & final exit**: Never auto-switch a final exit node, country/region, account, or device identity; never fall back to `DIRECT` or bypass a failed check.
- **Explicit two-hop & transit pool boundary**: Multi-node / subscription-based failover (`fallback` / `url-test`) is allowed **for the first-hop transit layer only**; the final exit node must always be a single fixed concrete node (zero `DIRECT`, zero final-exit failover).
- **Exit interface restriction**: Bound exit interfaces must be physical/dial-up (`en*` / `ppp*`) — **never `utun*`** (prevents silently routing through the host's Clash TUN).
- **Region & static IP checks**: Exit region verification requires two agreeing providers (contradictory results stop fallback; never log provider payloads or raw IPs). Per-node static exit IP lock (`exit-ip-lock.cjs`) is default OFF, stores HMAC-only baselines, and hard-blocks (`exit-ip-drift`) without auto-retry until explicitly confirmed.
- **Never weaken protection for convenience**: Do not enable `bypassPermissions`, browser MITM, false health-check responses, implicit global changes, or silent identity cleanup.
- **Secrets & credentials**: Never print, cache, or log controller secrets, OAuth URLs/tokens, or proxy passwords. Never copy the development Mac's accounts, secrets, or personal profiles. Backups/exports must not implicitly bundle subscription credentials.

### Environment & Data Ownership
- **Per-environment isolation**: Strictly 1 environment = 1 account = 1 exit = 1 device identity. Retain `local.cac.desktop`, `.cac`, `CAC_*`, `cac`, and existing service labels (renaming breaks ownership and recovery).
- **No concurrent dual-UI state access**: Never run legacy and new interfaces against the same state, and never restore backups over newer unrelated owned edits.
- **Third-party licenses**: Record MIT/Apache-2.0 ports in `THIRD_PARTY_NOTICES.md` with source commit and license text. **Never copy GPL source code** into CC Care (Mihomo & converters are invoked only as separate standalone executables).

### Native Privacy, VSCode & Dedicated Firefox
- **Native privacy**: Per-binary offline attestation only (`docs/protection/DEVICE_PRIVACY.md`); never enable legacy `hooksVerified` or copy another Mac's verification record.
- **VSCode hardening**: Never modify the user's installed VSCode app or ordinary extensions directory, never trust an unreviewed VSIX hash, and **never disable Electron's sandbox** to fake a passing test. Container-only VSIX pins (e.g., 2.1.354) must never be selectable for native environments.
- **Dedicated Firefox**: Use only CC Care's owned Firefox profile (standard privacy defaults, auto-update off by default via profile preference); never import personal browser profiles.
- **DNS & IPv6**: DNS policy is global and owned by at most one environment (`docs/protection/NETWORK_PROTECTION.md`). Never silently discard existing DNS policies or assume LAN DNS is hijacked.

---

## 3. Container Backend & Host Exec Bridge Invariants

### Isolated Container Backend (`runtime/strict-container.cjs`, `container-cli.cjs`, `backend-migration.cjs`)
- **Backend selection & migration**: `envs/<n>/strict/backend.json` (`container` default for fresh macOS environments; legacy environments without it stay `native`). Switching must go through `backend-migration.setBackend` under the sessions lock (refusing while any managed session or Guard is live or uncertain). Native-to-container upgrades reset the Linux identity and any legacy container volume, archive native client state outside the mounted config directory and clear file-based login. Never copy Keychain secrets into `.credentials.json`; the desktop previews deletion of the old Keychain login and defaults it on. Container logins are performed fresh.
- **Outside-image Linux Claude binary (`runtime/container-cli.cjs`)**: Image v6 (`cccare-strict:6`) contains no Claude binary. Reviewed Linux pins live in `program-catalog.containerCli` and store `claude` (`0555`) under `software/claude-code-linux/<v>/<arch>/`. Every launch re-verifies SHA-256 (inode/mtime cached, refusing links/wrong mode/owner) and mounts a single `--mount ...,dst=/usr/local/bin/claude,readonly` into workload containers only (`assertWorkload`). Missing or damaged binaries fail closed — never substitute another version.
- **Identity**: Per-environment natural hostname, locally administered MAC, random `machine-id`, and non-reserved Linux username in `strict/identity.json` (0600). Rotate only explicitly with no containers running. Seed fresh home volumes with uid `1000` unprivileged init (`homeInitArgs`) — never root or elevated caps.
- **Mount & env boundaries**: `forbiddenMount` is the single mount policy — never mount `/`, host `$HOME`, system dirs, credential dirs (`.ssh`, `.aws`, `.gnupg`, `.docker`, `.orbstack`, `.kube`, `gh`, Keychain, TCC, etc.), Docker sockets, or other environments' CC Care data. `EXEC_ENV` is a fixed allowlist; never pass host proxy vars, `ANTHROPIC_*` overrides, or SSH agents into the container.
- **Host auto-exec protection (`runtime/host-exec-files.cjs`)**: Inside writable project mounts (and linked git worktrees), mount `.git/hooks`, `.git/config`, and `config.worktree` `:ro`, protect host auto-executed project files (`.envrc`, `.vscode/*`, `.claude/settings*`, `.mcp.json`, etc.), and warn on post-session changes.
- **Container account & OAuth**: `runtime/accounts.cjs` reads `<configDir>/.credentials.json` offline (`0600`, non-symlink, `nlink === 1`, bounded size; never returns/logs tokens). `container-login.cjs` hands off OAuth URLs only to dedicated Firefox and bridges single-use state-verified localhost callbacks via `docker exec -i socat` (zero `-p` ports).
- **VSCode IDE bridge (`runtime/container-ide-bridge.cjs`)**: Active for `vscode: true` only (never Cindy/terminal). Constant-time `x-claude-code-ide-authorization` verification, stripped WS extensions, strict JSON-RPC & `ALLOWED_TOOLS` allowlist, workspace-bounded file args (never raw pass-through, blocks `executeCode`).

### Controlled Host Exec Bridge (`runtime/container-host-bridge.cjs`)
- **Caller detection is fail-closed whitelist-only**: Veto `--strict-mcp-config`, `remote-agent/workspaces`, `cindy_exec`/loopback tunnel MCPs, already-disallowed `Bash`, and login runs; enable **only** for verified local `vscode`, interactive `terminal` (non `-p`), or `cindy-local` (`CLAUDE_CODE_ENTRYPOINT=sdk-ts`, or `claude-desktop` with `CLAUDE_AGENT_SDK_VERSION`/`CAC_CLIENT=Cindy`, + bidirectional `stream-json`), or `orca-local` (`CLAUDE_CODE_ENTRYPOINT=orca` + bidirectional `stream-json`). Never broaden to unknown callers.
- **No network expansion**: Single-port hardened `host-bridge-<8hex>` sidecar (`hostBridgeArgs`/`assertHostBridge`, `IMAGE_VERSION=6`), `NO_PROXY=127.0.0.1,localhost` only; never expose `host.docker.internal` to the workload container.
- **Timeouts & cleanup**: Foreground `run_command` defaults to 120s (max 600s) with 15s Streamable HTTP SSE `: waiting` keepalives and container `MCP_TOOL_TIMEOUT=660000`. Track **and kill both foreground and background** child process groups in `bridge.close()`.
- **Permissions & MCP hygiene**: Enforce `allowExternalRead` / `allowExternalWrite` in **all** modes (including `full-host` and `~` auto-full-host). Keep `run_command` enabled by default for efficiency and describe `commandScope` honestly as starting-directory only. Merge `--mcp-config` with collision-free key naming (`local_workspace`, `local_workspace_tools`, `local_workspace_2`...). Pass all exposed/proxied tool schemas and wording through `checkWording`.

### Built-in Apple Virtualization (`embedded-vz`)
- **Zero-GPL native VM & air-gapped runtime**: `macos/VZHelper.swift` uses Apple `Virtualization.framework` directly (signed with `macos/vz-helper.entitlements`, zero Lima/QEMU/GPL). Normal runtime boots with `networkDevices = []`; first-time bootstrap NAT requires **both** `config.bootstrapNat == true` AND explicit `--allow-bootstrap-nat` CLI flag.
- **Scoped `vsock` & zero-`SIGBUS` VirtioFS**: Allow-listed `127.0.0.1:<port>` host listeners are forwarded over Virtio `vsock` + `172.17.0.1` **only** to `socat` sidecars (`ExtraHosts` never injected into workload containers). **Never mutate an active `VZVirtioFileSystemDevice.share`** (replaces the FUSE session and triggers `SIGBUS`/`ESTALE` in running containers): cache verified Linux Claude on VM local disk, mount `session-files` once on immutable `cccare-static`, and allocate dynamic directories onto independent `slot-0..15` VirtioFS devices under `shares.lock` with guest `mount_slot`/`umount_slot` (only clear a slot after synchronous `umount` succeeds; never share `/` or `$HOME`). Slots are a cache held only by live owners: reclaim idle slots before every allocation, and copy small read-only directories (≤ 4000 entries / 64 MB, symlinks recreated verbatim, files opened `O_NOFOLLOW`) into the session's `session-files` staging dir instead of allocating a slot, so per-task temp folders never consume slots. Lossless OrbStack → `embedded-vz` migration preserves `strict/identity.json` and `.credentials.json`.

---

## 4. Packaging, Platforms & Lifecycle

- **Distribution manifest & CLI parser**: Register every new `runtime/*.cjs` file in `scripts/desktop-distribution-files.json`, and register every new CLI flag in `bin/cac.cjs` `parse()` `bools`/`allowed`.
- **Single open-source edition (`open`)**: No commercial activation gate or personal/beta edition split. Run `bash scripts/fetch-engines.sh` (automatically invoked by `scripts/build-mac-app.sh`) to fetch the hash-verified Mihomo binary and build `cccare-convert` from vendored source.
- **macOS signing & Node runtime**: Certificate-free local ad-hoc signing via `scripts/sign-mac-app.sh` (sign native components before generating the resource manifest, then sign outer bundle; never disable Gatekeeper or require Developer ID). Never bundle the build Mac's Node binary — use pinned official Node via `scripts/fetch-node.sh` (see `scripts/AGENTS.md`).
- **Windows (`one main`)**: Shared `runtime/` with `runtime/platform/support.cjs` gating unsupported features fail-closed; Mac bundle verification rejects all Windows binaries; build Mihomo/converter from vendored source (never ship downloaded binaries); never re-introduce per-program WFP strict mode; refuse launching unprotected Claude on Windows.
- **Service & launchd lifecycle**: Quitting the UI must preserve the running Guard. Stop services before rollback/removal. Guard launchd jobs must use explicit `Interactive` scheduling and the real runtime binary in `Program`/`ProgramArguments[0]`; changed plists require reload (not just kickstart).

---

## 5. Verification & Evidence Contract

- **Environment**: Node.js 22+, install with `npm ci --ignore-scripts`. Run tests in a clean environment (`env -i PATH="$PATH" HOME="$HOME"` and fresh temp `CAC_HOME`).
- **Core commands**:
  ```bash
  npm run check
  npm test
  CAC_MIHOMO='/absolute/path/to/mihomo' npm run test:integration
  npm run pack:release
  npm run test:package
  ```
- **SwiftUI changes**: Typecheck all `macos/*.swift` files (`CC Care` app, `NetworkHelper.swift`, `VZHelper.swift`) with `xcrun swiftc -typecheck` and run the Swift UI verification scripts (`scripts/verify-strict-ui.swift`, `scripts/verify-app-update-ui.swift`).
- **Strict honesty on evidence**:
  - Skipped tests are **not** passes.
  - Always report **Verified** vs **Unverified** separately. Never claim real-Mac OrbStack, real Guard/TUN, real Cindy/VSCode GUI, or real OAuth acceptance based on unit/loopback/mock tests.
  - Known nested-sandbox caveat: `test/fingerprint-hardening.test.cjs` may fail with `EPERM` on macOS Seatbelt `sandbox-exec` when run inside a sandboxed agent runner; report it explicitly rather than hiding or weakening the test.
- **Branching**: Never commit directly to `main` or release branches, and never publish/release unless explicitly instructed.
