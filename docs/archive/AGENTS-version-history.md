# AGENTS.md Historical Per-Version Notes Archive (0.11 – 0.37)

> Archived on 2026-12-22 to keep the root [AGENTS.md](../../AGENTS.md) concise and evergreen for coding agents.
> For current development rules and security invariants, read [AGENTS.md](../../AGENTS.md).
> For user-facing release history, read [CHANGELOG.md](../../CHANGELOG.md).

---

## Desktop 0.37.0 isolated container as the main mode (core preview.93)

User decision (2026-12-22, plan docs/隔离容器主力化迭代方案.md): the container backend
is the main mode; native stays available as 旧模式. Stay within 0.37.x; no 0.38/1.0 yet.
- `backend-migration.setBackend` (desktop `strict-backend-set`) is the only backend
  switch: under the environment-sessions lock it refuses while Guard is loaded
  (the protection monitor watches backend.json and would latch) or while any session
  other than cli/cli-child/claude/claude-child/privacy-process exists (dedicated
  VSCode/Firefox were prepared for the other backend). Unchanged is a no-op.
- The UI switches through one confirmed run (`SetupRunSaveKind.backend`: stop when
  running, strict-backend-set, prepare, deploy, start). The upgrade sheet
  (`BackendMigrationSheet`, fed by read-only `backend-migrate-plan`) is the
  confirmation; it requires runtime and image ready. Follow-ups run only after the
  run finished (`backendFollowUpsDue`), any failure clears them: legacy 0.34 volume
  cleanup (default on, only when one exists), Keychain login removal (default OFF,
  `native-login-remove-plan/apply`, exact two items, never reads secrets), then the
  container login. Logins are never migrated. 切回旧模式 uses the same run after a
  structured confirmation (`desktop-backend-native`).
- `consumeStrictResult` returns true only when it started the next command itself;
  status reads and the backend change fall through so the queue and setup runs continue
  (the old early return dropped the dashboard refresh after a switch).
- IA: “Claude 与账号” (old name stays a search alias); 运行环境 tab
  (`RuntimeEnvironmentPanel`: backend, container status, self-test, identity, data);
  the account page's 登录 Claude… is the only login entry; settings tab key 严格模式
  now renders `ContainerSoftwarePanel` (隔离容器软件: runtime, shared image, legacy
  volume cleanup for native envs). The 0.34 global switch `strictModeEnabled`, its
  bar and the project-row strict button are removed; the strict-terminal core path
  stays for compatibility but has no UI. Sidebar rows tag 容器/旧模式 from the catalog
  `claudeBackend` (environments.cjs, `unknown` on an unreadable record).
- First setup shows container software/image inline (`FirstSetupContainerCard`), offers
  先用旧模式 only for an unconfigured environment without container software, and ends
  with the container login prompt. Image preparation is never started automatically.
- The Linux Claude binary outside the image (next section) ships in the same 0.37.0.
  Not done in 0.37.0: a version picker UI (`container-cli-select` exists; only one
  version is pinned), offline image import (test builds only, user decision), container
  version review (V3). Swift was not type-checked in the agent session (Linux container);
  run both editions' typecheck and scripts/verify-strict-ui.swift on a Mac before release.

## Container Claude binary outside the image (part of desktop 0.37.0, core preview.93)

Plan docs/隔离容器主力化迭代方案.md V1/V2 (command line part). Supersedes the
"strict image is pinned to" a Claude version sentences above.
- The image (`IMAGE_VERSION=6`, tag `cccare-strict:6`) holds no Claude. Pins live
  in `program-catalog.containerCli` (version → platform → official manifest
  SHA256). Only linux-arm64 is reviewed; never invent a value for another platform.
- `runtime/container-cli.cjs` owns `software/claude-code-linux/<v>/<arch>/`
  (`claude` 0555, not 0444: the container user must execute the bind; plus
  `receipt.json`). Every use re-hashes (in-process cache keyed by inode and
  times), refusing links, extra names, other modes or owners. Download (official
  bucket, `download` TLS scope, no redirect) and import (digest decides the
  version, unknown files refused before any write) never run the file.
- A workload carries exactly one extra bind, `--mount ...,dst=/usr/local/bin/claude,readonly`
  from that store for the selected version (`assertWorkload`); self-test, egress,
  IDE bridge and home seeding get none. `forbiddenMount` is unchanged.
- `envs/<n>/strict/claude-version.json` (0600) selects a version; absent means
  recommended. Selecting requires a verified copy and no container session.
  Missing or damaged programs refuse launch; never substitute another version.
- Program cleanup keeps the recommended and every selected version, and all of
  them while any environment has a recorded container.
- Not verified with a real container runtime: image v6 build, the bind's
  execution on OrbStack, real download.
- UI: `StrictStatus.containerReady` = image ready AND verified binary; launch, login,
  migration and first setup gate on it, the self-test only on the image. Prepare buttons
  read 下载程序… when only the binary is missing (strict-prepare downloads it, progress
  stage `claude`); 隔离容器软件 offers 从文件导入… (`container-cli-import`, NSOpenPanel).
  An older App status without `claudeBinaryReady` falls back to `imageReady`.

# CC Care — development and target-Mac deployment

## Container Host Exec Bridge invariants (`runtime/container-host-bridge.cjs`)

Durable rules for the containerized host bridge (full release notes belong in `CHANGELOG.md`, not here):
- **Caller detection is fail-closed whitelist-only**: veto `--strict-mcp-config`, `remote-agent/workspaces`, `cindy_exec`/loopback tunnel MCPs, already-disallowed `Bash`, and login runs; enable ONLY for verified local `vscode`, interactive `terminal` (non `-p`), or `cindy-local` (`CLAUDE_CODE_ENTRYPOINT=sdk-ts` + bidirectional `stream-json`). Never broaden to unknown callers.
- **No network expansion**: single-port hardened `host-bridge-<8hex>` sidecar (`hostBridgeArgs`/`assertHostBridge`, `IMAGE_VERSION=6`), `NO_PROXY=127.0.0.1,localhost` only; never expose `host.docker.internal` to the workload.
- **Timeouts & keepalive**: foreground `run_command` defaults to 120s (max 600s) with 15s Streamable HTTP SSE `: waiting` keepalives and container `MCP_TOOL_TIMEOUT=660000`. Track AND kill BOTH foreground and background child process groups in `bridge.close()`.
- **Config & MCP hygiene**: enforce `allowExternalRead` / `allowExternalWrite` in ALL modes (including `full-host` and `~` auto-full-host); keep `run_command` enabled by default for usability and describe `commandScope` honestly as starting-directory only; merge `--mcp-config` with collision-free key naming (`local_workspace`, `local_workspace_tools`, `local_workspace_2`...); filter all exposed/proxied tool schemas and wording through `checkWording`.
- **Distribution & CLI**: register every new `runtime/*.cjs` file in `scripts/desktop-distribution-files.json`, and register every new CLI flag in `bin/cac.cjs` `parse()` `bools`/`allowed`.

## Container backend Phase 2 (feat/strict-container-backend)

Completed Phase 2 of `docs/容器后端设计.md` on `feat/strict-container-backend`:
- **Pure-container environments (2A)**: `desktop-workflow.cjs`, `desktop-profile.cjs`,
  `desktop-launch.cjs`, `desktop-terminal.cjs`, `guard.cjs`, `protection-monitor.cjs`,
  `connection-safety.cjs`, `desktop-settings.cjs`, `desktop.cjs`, and
  `protection-report.cjs` allow `backend === 'container'` environments to complete
  setup, start Guard, open project/login terminals, run Cindy (`bin/claude`), and stay
  continuously monitored without requiring a Mac Claude binary, macOS preload
  verification, or VSCode plugin hardening. `protection-monitor.cjs` watches
  `strict/backend.json` + `strict/identity.json`, `managed.json`, and dedicated Firefox
  (`user.js`, `prefs.js`, `fingerprint.json`) and latches fail-closed on tampering.
  Native environments keep every existing gate unchanged.
- **Container account display from `.credentials.json` (2B)**: `runtime/accounts.cjs`
  adds offline `observeContainer(c)` for container-backend environments, checking
  `<configDir>/.credentials.json` (strict `0o600`, non-symlink, `nlink === 1`, `<=64 KB`)
  and `<configDir>/.claude.json` (`oauthAccount`, `<=2 MB`, non-group/world-writable,
  non-symlink, `nlink === 1`), returning `credentialSource: 'credentials-file'` without
  invoking the Mac binary or Keychain and never returning/caching/logging tokens.
- **Authenticated per-session VSCode IDE WebSocket bridge (2C, `IMAGE_VERSION=5`)**:
  `runtime/container-ide-bridge.cjs` validates `<c.configDir>/ide/<port>.lock`
  (0600, matching workspace folder, live PID owned by `vscode/host-status.json`) and
  runs a loopback host gate (`createGate`) that ONLY allows `GET` WebSocket upgrades
  with a constant-time verified `x-claude-code-ide-authorization` token (refusing
  `CONNECT`, `POST`, non-WS HTTP, and bad tokens with 403). For `vscode: true` runs
  only, `strict-container.cjs` spawns a per-session hardened `ide-bridge-<hex>`
  sidecar (`--read-only`, `--cap-drop ALL`, `--user 1000:1000`, `assertIdeBridge`),
  wires `runtime/strict/start.sh` loopback `socat` (`bind=127.0.0.1` + `NO_PROXY=127.0.0.1,localhost`),
  and tears down both sidecar and host gate in `finally`. Cindy and terminal runs
  never activate the IDE bridge.
  The gate is not a pass-through: VSCode's IDE server also offers `executeCode`
  (Python in the Mac's Jupyter kernel) and file operations on any Mac path, and the
  container can read the lock token. After the upgrade the gate strips
  `Sec-WebSocket-Extensions` (no compression), parses every frame both ways and
  closes on binary, RSV, oversized (16 MiB) or malformed frames. Client JSON-RPC
  methods: initialize, ping, tools/list, tools/call, notifications/*, responses.
  Tools: `ALLOWED_TOOLS` only (selection, open editors, workspace folders, tabs,
  diagnostics, openFile, openDiff, checkDocumentDirty, saveDocument); file arguments
  must resolve (given and real path) inside the session's writable binds and never
  name `.git`/`.hg`/`.sl`/`.jj` or a host-exec-files rule. tools/list replies are
  filtered to the same list. Never widen this to a raw pipe or add executeCode.
- **macOS SwiftUI Phase 2 integration (2D)**: `Controller.swift`, `ProjectActions.swift`,
  `StrictMode.swift`, `ChangeFlow.swift`, `Workbench.swift`, and `ClaudePage.swift`
  consume `claudeBackend`/`pureContainer`/`vscodeOptional`/`containerImagePrepared`,
  allow pure-container setup with Firefox only, enable the Workbench terminal button
  without a Mac Claude binary, show runtime backend & account credential source badges,
  and pass both commercial and personal `xcrun swiftc -typecheck`. Real-machine OrbStack
  v5 image build + live Guard + Cindy + `.credentials.json` + VSCode IDE diff/selection
  acceptance on a Mac remains unverified until manually run.

## Cage-inspired container, network, import and durability iteration (feat/strict-container-backend)

Iterated on `feat/strict-container-backend` per `docs/借鉴Cage学习方案.md` (reference:
Claude Cage `1e67196ade5c015f10bd75ecf5ded556dbeee9cd`; Apache-2.0/MIT notices and
license copies recorded in `THIRD_PARTY_NOTICES.md`, no GPL code copied):
- **P0-1 Host auto-exec & Git protection**: `runtime/host-exec-files.cjs` protects
  ~50 host auto-executed project files (`.envrc`, `.vscode/*`, `.claude/settings*`,
  `.mcp.json`, hook configs, etc.), rejects unsafe `.git`/bare-repo roots, mounts
  `.git/hooks` and `.git/config` (and linked worktree gitdir equivalents) `:ro`
  inside writable project mounts, and snapshots before/after container exit to
  warn on created/modified auto-exec paths.
- **P0-2 Per-env container username & private `.claude` mount**: `guest-identity.cjs`
  generates a natural per-env Linux username (avoiding reserved/product names),
  `IMAGE_VERSION=3` removes the static `claude` user, workloads bind synthetic
  `/etc/passwd` + `/etc/group` `:ro` overlays and mount `c.configDir` to
  `/home/<user>/.claude` (same `HOME`/`CLAUDE_CONFIG_DIR` inside the container,
  keeping `selftest` zero-mount).
  `IMAGE_VERSION=4`: a fresh home volume is root-owned, so `ensureResources` seeds it
  once (`homeInitArgs`: uid 1000, no network, `--cap-drop ALL`, read-only, `/bin/true`)
  by mounting it empty over the image's uid 1000 `/usr/local/share/home-template`
  (copy of /etc/skel); Docker copies the files and ownership. Never seed with root or
  capabilities. Verified on OrbStack: home, ~/.cache and `git config --global` writable,
  `.git/hooks`, `.git/config`, `.envrc` still refused. Volumes created by the unreleased
  v3 image stay root-owned; remove them with strict-cleanup.
- **P0-3 Container login handoff + localhost callback bridge**:
  `runtime/container-login.cjs` watches container stdout/stderr line-by-line for
  official Claude OAuth URLs and opens them only in the environment's dedicated
  Firefox (`strict-login` / `desktop strict-login-terminal`). When `redirect_uri`
  targets `http://localhost:<port>/callback`, the host starts a single-use,
  state-verified (`timingSafeEqual`, no `Origin`) loopback listener and delivers
  that one request into the running container via
  `docker exec -i <id> socat - TCP:127.0.0.1:<port>` (stdin only, never argv;
  zero published `-p` ports and zero extra container outbound paths), falling
  back cleanly to manual auth-code paste when non-local or port-busy.
- **Default container backend for fresh macOS environments (user decision 2026-12-21)**:
  `environments.create` writes `strict/backend.json` (`container`) on macOS so
  brand-new environments use the container backend by default while existing /
  legacy environments without `backend.json` remain `native` silently. Exposed in
  `desktop strict-status` / `strict-backend-set` and `StrictMode.swift`. Cindy
  compatibility is preserved and covered by tests (`active-environment` launcher/
  `configDir`, non-TTY `-i` `stream-json`, same-path `cwd`, `/home/<user>/.claude`
  backed by `c.configDir`, `:ro` symlinked skill targets, SDK env allowlist, and
  own-environment `.claude` mount scoping in `forbiddenMount`).
- **P1-1 First-hop transit pool (user decision 2026-12-21)**: supersedes the
  0.31 rule prohibiting failover **for the first-hop transit layer only**; the
  final exit node remains strictly a single fixed concrete node (zero `DIRECT`,
  zero final-exit failover). `runtime/private-route.cjs`, `private-engine.cjs`,
  `guard.cjs`, `transit-refresh.cjs`, `dev-acceleration.cjs`, `node-probe.cjs`,
  `node-diagnose.cjs`, and macOS `RouteEditor`/`Workbench` support multi-node
  (1–300) and whole-subscription transit pools (`fallback` or `url-test` Mihomo
  group `cac-<env>-transit`), live `activeTransit` status reporting, safe pruning
  of deleted transit nodes on refresh (refusing when 0 remain or final exit
  vanishes), and real bundled Mihomo wire proof (`test/integration/two-hop-pool.test.cjs`:
  primary transit death switches to backup keeping the exact final exit IP, and
  all-transit death blocks fail-closed).
- **P1-2 Stepwise node dial error codes**: `runtime/node-diagnose.cjs` classifies
  dial/proxy failures into 21 fixed codes (`docs/节点连接失败错误码.md`), stored
  sanitized in 0600 state with a 10-minute TTL and surfaced via Guard, `desktop-status`,
  and macOS status actions.
- **P1-3 Import & node parsing**: `runtime/node-hosts.cjs` extracts hostnames scoped
  to concrete nodes; `node-policy.cjs` & `proxy-import.cjs` filter info placeholders,
  normalize legacy `uid`/`ws-path`/`ws-headers` aliases, expand macOS client
  discovery, refuse encrypted FLEN/age/SakuraCat configs, add Surge `.conf` and
  Quantumult X parsing, and add `ssh` node support (`runtime/node-schema.json`,
  inline PEM only, host-key warning).
- **P1-4 Multi-service exit IP & region fallback**: `net.cjs` probes up to 5 IP
  services (`probeIP` echo + sanitized `attempts`); `region.cjs` extends to 5
  providers while keeping fail-closed 2-provider agreement (`config.cjs` dynamic
  `region.HOSTS`, `dev-acceleration.cjs` expanded `PROTECTED_DOMAINS`).
- **P1-5 Mainland China exit IPv4 guard**: `runtime/exit-policy.cjs` ships the
  hash-verified MIT `mainland-ipv4.txt` CIDR list (Yifan Gao, 6204 prefixes) and
  hard-blocks (`mainland-exit`) in `net.cjs`/`guard.cjs` if the measured exit IP
  falls in mainland China.
- **P1-7 Exponential recheck backoff**: `guard.cjs` uses
  `RECHECK_BACKOFF_MS = [15s, 30s, 60s, 120s, 240s, 300s]` with `nextRecheckAt`
  surfaced in status/UI, keeping fast retry for `retainedFreshPermit` and network
  recovery, resetting on `ready` or `POST /_cac/check`, and never auto-retrying
  hard blocks.
- **P2-1 Explicit identity rotation**: `strict-container.cjs` adds `identityStatus`
  and `rotateIdentity({resetVolume})` (CLI `--reset-volume`, desktop
  `strict-identity-status`/`strict-identity-rotate`, `StrictMode.swift`) with an
  explicit account-linkage warning.
- **P2-2 Expanded container self-test**: `strict-container.cjs` adds `dns-resolver`,
  `direct-dot`, `global-ipv6`, `link-local-metadata`, and `host-proxy-ports` (16
  checks total); any `unknown` result fails `passed`.
- **P2-3 Diagnostic timeline & manifest**: `runtime/diagnostic-timeline.cjs` keeps
  a bounded 64-entry 0600 enum-only timing ring log (lock wait, interface lookup,
  exit probe, renewal, recovery) and attaches an explicit `included`/`excluded`
  redaction manifest to diagnostic exports.
- **P2-4 Durable writes & opt-in keepawake**: `config.cjs` (`atomic`) and
  `local-data-fs.cjs` `fsync` file + parent directory (guarded on Windows/unsupported
  FS); `runtime/keepawake.cjs` adds a default-OFF macOS Settings toggle
  (`keepawake.json`) that holds `/usr/bin/caffeinate -i -w <pid>` during active
  `launch.cjs` / `strict-container.cjs` sessions and auto-pauses below 20% battery
  via `/usr/bin/pmset -g batt`.
- **P1-6 Per-node optional static exit IP lock (default OFF, user decision 2026-12-21)**:
  `runtime/exit-ip-lock.cjs` stores per-final-node lock state and HMAC-only IPv4
  baselines (`envs/<n>/exit-history/ip-lock.json`, reusing `history.key`, never
  storing full IPs or exposing HMAC tags). Default OFF with zero disk writes;
  when enabled for a node, the first verified exit sets the baseline, switching
  nodes restores each node's own rule, and any IP change (even within the same
  country) hard-blocks Guard (`exit-ip-drift`, no auto-retry) until explicitly
  confirmed via `desktop exit-ip-lock-confirm` or `ConnectionPage.swift`.
- **Deferred**: P3-1 (built-in Lima VM), P3-2 (ethernet-frame container network),
  and P3-3 (Claude quota display) remain deferred to separate proposals.
- **Not yet real-machine verified**: OrbStack build/run of `IMAGE_VERSION=3`
  (no static `claude` user, `:ro` `.git/hooks` & `/etc/passwd` overlays), real
  dedicated-Firefox OAuth container login (including live `docker exec socat`
  callback delivery), real Cindy/VSCode `/home/<user>/.claude` readback, real
  physical-interface multi-provider transit pool failover, real Guard/engine dial
  failure traces, and real macOS `caffeinate` + `<20%` battery pause.

## Windows edition: one main, platform support table

User decision (2026-12-02): Windows and macOS stay on one main and share
`runtime/`; Windows is not a separate branch. Rules:
- `runtime/platform/support.cjs` is the only record of what each desktop feature
  does per platform (available / preview / unsupported). `desktop.main` refuses
  unsupported features first, and on Windows refuses every unmapped action.
  A feature becomes `available` on Windows only after real-machine acceptance
  (docs/windows/WINDOWS_BUILD_AND_TEST.md). While any RELEASE_CORE feature is
  not available, Windows builds are `-preview` and must not be sold.
- Mac Apps never carry Windows programs: verify-mac-bundle refuses .exe/.dll/
  .ps1/.msi, windows-* directories and the Windows helpers.
- POSIX ownership and permission checks go through `runtime/platform/posix.cjs`
  (macOS: exactly `process.getuid()` and `stat.mode`). On Windows the CAC home
  gets a protected owner-only NTFS DACL, verified by cccare-win-helper; without
  the helper, or with any other account granted access, checks refuse.
- Windows process identity uses the helper's creation time in the macOS
  `proc-start:<sec>:<usec>` format; an exited process has no identity.
  Windows Guard runs `guard serve` in a kill-on-close job; stop asks Guard
  (`POST /_cac/stop`, X-CC-Care-Check) to close itself before terminating.
- Opening Claude on Windows is refused until a Windows port of the per-binary
  privacy verification and a browser handoff exist (a login would otherwise open
  the default browser outside the route). Never start an unprotected Claude.
- The per-program WFP "strict" mode from the first Windows draft is withdrawn
  (one executable only, cut off the user's Firefox, unbindable by the same
  user). Do not offer it. Future strict mode: dedicated local account + service-
  held WFP rules by account; future container mode: Docker Desktop.
- Windows developer acceleration is `via: 'host'` only (no sandbox keeps Claude
  away from a transit listener or its credential file).
- Windows Mihomo and cccare-convert are built from the vendored, hash-checked
  source with pinned Go by `scripts/windows/stage-win-core.cjs`; never ship a
  downloaded proxy binary. JSON is written without a BOM.
- Windows licensing lives in the Tauri shell (`windows-app/src-tauri/src/license.rs`),
  same lease format, activation key and gate commands as macos/License.swift.
  The runtime never reads it.

## Container backend for new Claude versions (in progress, core only)

Claude Code 2.1.340+ ignores the privacy preload, so on the Mac it sees the real
hostname and MAC (Seatbelt can deny, never fake). Design: docs/容器后端设计.md.
- `envs/<n>/strict/backend.json` (`native` default when absent, or `container`).
  `launch.run` checks it after taking the `cli` lease: `container` runs the Linux
  Claude through `strict-container.exec` (terminal, Cindy and the VSCode panel all
  come through here); the Mac binary is never started. Switching never touches a
  running session. `cac strict backend|identity --env NAME`; no UI yet.
- Exec workloads mount host paths at the same path (working folder and the env's
  `.claude` rw, launcher path arguments ro except `--add-dir`, link targets inside
  ro argument folders, 4 levels/64 links); the macOS alias path Claude was given is
  the target and its real directory the source. `forbiddenMount` is the only
  mount policy: never widen it to the home folder itself, system folders, credential
  folders, Docker sockets or other CC Care data. The home folder is never mounted;
  a task started there runs at that path with nothing visible. `EXEC_ENV` is a
  fixed allowlist; never pass proxies, `ANTHROPIC_*` overrides or SSH agents.
- No TTY means `-i` without `-t` so stream-json (Cindy's Agent SDK, sdk MCP) passes
  through unchanged. Guard freshness, region, project auth settings and argument
  checks run before the container starts, as on the native path.
- Device identity: `runtime/guest-identity.cjs`, ported from Claude Cage
  (Apache-2.0, THIRD_PARTY_NOTICES). Natural hostnames, locally administered MACs,
  random machine-id; created once in `strict/identity.json` (0600), rotated only
  explicitly with no containers running. No product prefix, nothing from this Mac.
- `connection-safety.managedEntry(c,{container:true})` waives only the macOS
  preload verification; region and dedicated Firefox stay required. Phase 1 still
  expects classic preparation for Guard start and the other entries.
- The Linux Claude keeps its login in `<configDir>/.credentials.json`; an env that
  switches must log in once in the container. Account display still reads the
  Keychain (advisory). Real Guard conversation, real Cindy, real login and the
  VSCode panel are not yet accepted; OrbStack fixtures with a mocked Guard prove the
  plumbing only. The strict image is pinned to 2.1.354.

## Desktop 0.36.34 container-only plugin interface and local VSIX import (core preview.91)

- Exit-region launch diagnostics report bounded provider failures and identify
  disagreements without logging provider payloads or raw IPs. Verified old-route
  blockers are identified only by a known role and PID. Two matching providers
  remain mandatory, and a contradictory answer still stops fallback.
User decision (2026-12-22): container environments may use the newer plugin
interface (2.1.354, same release as the container image) and a slow Mac must be
able to install it from a file copied from another Mac.
- `program-catalog.containerPanel` pins container-only versions (decoded-zip
  SHA256/size, tree hash, extension.js/package.json/webview js+css/start.js,
  bundled Mac binary digest = Anthropic manifest checksum, Team ID Q6L2SF6YDW
  checked when pinned). They are not in `supported`/`native`/account versions and
  never become a native or recommended version. `descriptor()` marks them
  `containerOnly`; the installer then pins the bundled binary by digest instead of
  the browser-handoff review, because that Mac program is never run.
- `vscode.auditSource` accepts `main: ./start.js` only for these pins. The sealed
  copy still sets main to cac-entry.cjs and vscode-host loads the pinned
  extension.js (start.js's own fallback is a plain require), so start.js never
  runs and no V8 cache file enters the sealed directory. `prepare` and `inspect`
  refuse a container-only copy on the native backend (recognised by version, not
  only by the recorded `containerOnly` flag).
- Read from 2.1.354: every Claude launch, the folder-trust check and the update
  check go through `claudeCode.claudeProcessWrapper` (pinned by the facade, also
  through `inspect().globalValue`) or skip themselves. Exception: a root-owned
  managed policy (MDM plist or managed-settings) naming `claudeBinaryPath` makes
  the plugin run that program instead; CC Care cannot override it. Out of scope
  like other admin/root changes; do not claim the panel defeats it.
- The facade refuses `extensions.installExtension` and the VSIX install commands
  (the plugin installs a bundled voice extension). Never allow installs into the
  dedicated VSCode.
- `extension-installer.importLocal` / `desktop extension-import <file>`: the file
  (zip or the Marketplace's gzip wrapper, O_NOFOLLOW, size-limited) is hashed
  first and must equal a built-in, approved or container-only pin; then it goes
  through the normal pinned install (same archive checks, tree/file pins,
  receipt, storage lease). The file's origin never matters and an unknown file is
  refused before anything is written. Never accept a file by version string,
  name or partial match.
- Container panel source: the Controller prefers the ready container-only pin
  and falls back to the native pin (`containerPanelSource`).
- Not verified on a real Mac yet: the 2.1.354 panel GUI against the container
  backend (send, diff, selection, model list), slower start without the V8 cache,
  and whether its new `--managed-settings` argument appears on a non-MDM Mac.

## Desktop 0.36.33 container-backend VSCode panel (core preview.90)

With backend=container the panel's wrapper (`bin/claude-vscode` → `cac run`)
runs Claude in the container and never starts a macOS binary, so
`vscode.prepare/inspect` skip native privacy attestation of the extension's
bundled binary and of `c.binary` only while `strict-container.backend` reads
`container` (an unreadable record counts as native). Switching back to native
makes inspect demand the attestation again, so such a copy cannot open a native
panel. The desktop setup in container mode never sends the Mac binary; it sends
the reviewed extension when downloaded, and the workflow then hardens the panel
without `privacy verify/enable`. The extension source audit, seal, wrapper,
settings and host self-test are unchanged. The workbench VSCode button stays
clickable and explains the one fix (update / prepare / download plugin) instead
of opening. Guard's protection monitor decides container vs native by
`strict-container.backend` alone (not by `privacy.mode`): a native-then-container
environment keeps privacy.mode=verified with a record that goes stale once setup
stops re-verifying the Mac binary, and the first 0.36.33 build latched
CC_PROTECTION_PRIVACY at the final start step on a second Mac. The 0.34 "隔离容器" row entry, its switch and readiness bar are hidden
for container-backend environments: that entry keeps a second login in the
volume under the same container device identity. Do not re-add it there.

## Desktop 0.36.29 standard Firefox privacy by default (core preview.86)

User decision (2026-12-13): new environments default the dedicated Firefox to
standard privacy (`natural`: native Canvas/Audio/WebGL, no letterboxing, FPP
limited to font visibility); enhanced privacy (`strict`) stays selectable. Only
fresh creations write `login-browser/fingerprint.json` (environments.create, and
cfg.create for an empty guarded directory); an absent file is still `strict`, so
legacy, imported and existing environments never change silently. Tool exits
never get one. Exit-region timezone/language, WebRTC off, location denied,
proxy lock and font hiding hold in both modes. This supersedes 0.25.6 only in
that the scoped hCaptcha Canvas exception exists under enhanced privacy; switching
to standard writes `granularOverrides: '[]'` because Firefox keeps prefs that a
later user.js omits.

Guard's protection monitor, the language trial and every user.js comparison must
pass the saved fingerprint mode (main compared against strict, which latched a
natural-mode browser). The monitor also watches fingerprint.json.

The explicit browser check (never the login preflight) compares two renders of a
synthetic canvas and offline audio inside the page and reports only
consistent/different/unknown (schema 4); no samples or digests leave the page.
`profileStorageOwned` checks the owner marker and that common storage roots are
not links out of the profile: null only when nothing exists yet, false on any
other refusal. It never reads site data.

The container feature is shown as "CLI 容器隔离" (supersedes the 0.34.2 name);
the container is 隔离容器, its terminal 容器终端. Internal keys (`严格模式` tab,
strict-* commands, `strictModeEnabled`, kinds) are unchanged.

## Guard stop waits for its processes (transit refresh / acceleration runs)

Incident 2026-12-13: a confirmed transit refresh stopped Guard and then refused.
`launchctl bootout` can drop the job before Guard and its private engine have
exited (engine close waits up to 2 s), and the next write (`transit-refresh-apply`,
`dev-acceleration-apply`, engine preparation) saw them as live non-CLI sessions.
The refusal was rendered as "退出 Claude 终端…", so Cindy looked guilty; CLI/Cindy
sessions never block these runs. `deploy.service(c,'stop')` now waits up to 10 s
for the Guard PID (from launchd) and the engine PID in a process.json owned by that
Guard, and refuses with a clear message if they are still exiting. Non-CLI
refusals append `environment-sessions.nonCliBlockerReasons`; the App names those
reasons and says terminal/Cindy Claude need not exit, including on automatic
transit follow. Do not exempt guard/private-engine/unknown kinds instead.

## Desktop 0.36.31 one-click commercial update (core preview.88)

User decision (2026-12-20): the commercial update must be one click, without
adding Sparkle. The signed Ed25519 manifest and SHA256 check of
`runtime/app-update.cjs` stay the only trust root; nothing else is downloaded or
trusted. The new pieces only automate the old manual drag:
- `runtime/app-install.cjs` (`desktop app-update-stage <current> <appPath>`)
  requires an already downloaded, manifest-verified DMG, mounts it read-only
  (mount-point compared by real path: hdiutil reports `/private/var/...`),
  checks the App on the image and again after `ditto` into a hidden sibling of the
  installed App (`.CC Care.update-<epoch ms>-<8 hex>.app`, same volume so the swap
  is a rename): bundle id local.cac.desktop, version equals the signed manifest,
  `CCCareEdition` commercial, `LSMinimumSystemVersion` against `sw_vers`, and
  `codesign --verify --deep --strict`. Any failure removes the copy and always
  detaches the image. The installed App must be a non-symlink bundle outside
  /Volumes and AppTranslocation, in a writable folder, itself commercial.
  `desktop app-update-sweep` removes only such hidden update/previous folders
  older than 10 minutes, at startup; never any other name.
- `runtime/app-swap.sh` (copied by the App to a private temp file, started right
  before `NSApp.terminate`) waits up to 60 s for the App's PID to exit, refuses
  unless staged/backup are the exact hidden siblings, renames installed to the
  backup name and staged into place, opens the new App and waits for a CCCare
  process; if the move or the start fails it puts the old App back. The
  `CC_CARE_*` environment overrides exist for tests only.
- The UI (`AppUpdatePanel`, `Controller.startAppUpdate/installAppUpdate`) shows
  one primary button: 更新到 x → (download, stage) → 重启并更新 with a
  confirmation. Startup and foreground checks (`quietCheckAppUpdate`, at most
  every 6 hours, never while busy, commercial only) show a sidebar notice and
  never an error. Quitting never stops Guard, deletes environments or touches
  licenses; the 0.36.8 run (更新并重新启动…) still does the protection side. The
  manual "打开安装包手动更新" stays for read-only or image locations.
- When the swap cannot finish (exit 4-7: refused rename, e.g. macOS App
  Management, missing staged copy, new App not starting) app-swap.sh reopens the
  installed App the user quit and writes `~/.cac/app-update-result.json`
  (`{"code":N,"at":epoch}`, 0600; exit 3, "old App did not quit", writes nothing).
  The App reads and deletes it once at startup (`reportFailedAppSwap`, ignored
  when older than an hour) and shows the reason in the update panel and a sidebar
  warning. Never request the App Management permission for CC Care: the manual
  "打开安装包手动更新" path covers a refusal.
- Real stage and swap were run against a copy of the built commercial App and a
  real DMG; the full quit-and-relaunch of the GUI against a published newer
  release is observed on a Mac, not covered by fixtures.
- Building on this Mac (macOS 27, Xcode Swift 6.4) inside a restricted agent
  session needs `CAC_SWIFT_PLUGIN_PATH` set to Xcode's
  `Platforms/MacOSX.platform/Developer/usr/lib/swift/host/plugins`.

## Desktop 0.36.28 copy-on-write program copies and automatic stale cleanup (core preview.85)

User decision (2026-12-03): program copies must not keep piling up. Measured on
the owner's Mac: 12 sealed copies of the same 2.1.321 plugin (321 MB each,
differing only in cac-policy.json and its seal), 16 App runtime copies and 7
background snapshots, about 6 GB of 9.5 GB.
- `runtime/clone-copy.cjs` copies trees with APFS clones: Node 22 has no
  clonefile on macOS (COPYFILE_FICLONE silently copies, FICLONE_FORCE is
  ENOSYS), so it runs `/bin/cp -cR` and then `xattr -rsd com.apple.quarantine`
  (cp -c cannot drop attributes; the plain copy never carried quarantine). Any
  failure or another platform falls back to fs.cpSync. Used for the sealed
  plugin copy (vscode.cjs) and the release engine (release.cjs);
  RuntimeStore.swift clones each App runtime file with clonefile(2) and hashes
  the clone itself, falling back to the streamed copy. Clones are independent
  files with one link, so seals, inventory hashes and storage's nlink checks are
  unchanged. Never use hard links for this. Directory sizes overstate real use.
- Undo retention: per environment the newest applied deployment record for
  every managed file path (one step back per file) replaces RETAIN_RECORDS=3. A
  record with an operation lacking a path is kept. Unfinished records and the
  newest finished workflow still protect.
- `storage.autoPrune` (desktop `storage-auto-prune`) runs only after a confirmed
  setup run is finished (`setupRunRecord.finished`, i.e. `desktop ready` passed),
  in the background, never on App startup (the 0.36 rule stands). It is the
  ordinary cleanup (plan, lock, fresh recheck, detach to storage-trash, receipt)
  limited to plugin/desktop/runtime/discard items that are deletable in normal
  mode; any warning removes nothing. Downloads, backups, caches and incident
  copies stay manual. Rows carry `usage` (current/undo/stale/unknown/data) and
  reports `usageBytes`; the storage page shows these three columns.
- Build: the default Node was `/opt/homebrew/bin/node` (also in the commercial
  release workflow), which bundled Homebrew dylibs (minos 15 here) and, with the
  official build, no Node license at all (`ThirdPartyNotices/manifest.json` was
  `[]` since 0.36.22). The build now fetches the pinned official archive
  (`scripts/node-toolchain.json`, `scripts/fetch-node.sh`), copies its LICENSE to
  `ThirdPartyNotices/node-LICENSE`, and both the build and verify-mac-bundle refuse
  a non-empty `Resources/lib`, a missing Node license or a node minos above
  LSMinimumSystemVersion.
- Inside a sandboxed CC Care session /bin/ps fails, so the scan reports every
  program as unknown and autoPrune deletes nothing; that is the intended
  fail-closed result, not a bug.

## Desktop 0.36.27 source-declared resolvers for node servers (core preview.84)

Incident 2026-12-03: an airport's transit domains CNAME to an Alibaba GTM name
that answers NODATA to every public resolver (checked at the authoritative
server); only the provider resolver named by the subscription's
`nameserver-policy` (plain TCP DNS) returns the entry IPv4. Codex's CNAME
follow-up did not address this. `runtime/source-dns.cjs` now mirrors how
Mihomo resolves proxy servers: `proxy-server-nameserver-policy` when
`proxy-server-nameserver` is set, else `nameserver-policy`; plain domain
patterns only (`+.`/`*.`/`.`/exact, most specific wins), schemes udp/tcp/tls/
https, no `#proxy`, no geosite/rule-set, resolver IPs must be public.
- Hints come only from the same source bytes as the node
  (`readSourceSnapshot().dns`), so the preview's source hash binds them.
  Subscription downloads keep only policies matching their own server
  domains (`dns.nameserver-policy` in nodes.yaml); everything else is still
  dropped and nothing reaches the private engine's runtime DNS.
- Used only at explicit preview, transit refresh/auto-follow and read-only
  probing. Queries use DNS wire format bound to the selected interface's
  address; a resolver named by domain is located through the public DoH set
  first. Any non-public answer refuses; the TCP reach check and pinning are
  unchanged. A failing source resolver falls back to the public DoH set; the
  error names both.
- Transit allows plaintext source resolvers; the final hop only tls/https
  (`validate(pin,{finalHop:true})` on `engine.origin.endpoint`). Pins record
  `source-dns:<scheme>://<host>:<port>` (no path, no credentials).
- The current Codex diagnostics (DNS failure codes, role-specific messages)
  stay. Tests: test/source-dns.test.cjs (real loopback UDP/TCP resolvers).
  Inside a CC Care sandboxed session ~204 suite tests fail identically on the
  unmodified HEAD because /bin/ps cannot run; rerun the suite in a Terminal.

## Desktop 0.36.26 host-network developer download acceleration (core preview.83)

Developer-download acceleration (`runtime/dev-acceleration.cjs`, default off)
now supports `via: 'host' | 'transit'` on every built-in private-engine
(`private-mihomo`) environment, including single-hop direct VPS environments
without a two-hop transit:
- `via: 'transit'` keeps the existing 0.36.25 authenticated `cac-<env>-dev`
  listener on two-hop private engines (unchanged). Legacy configs without `via`
  default to `'transit'`.
- `via: 'host'` works on both single-hop direct VPS and two-hop private engines.
  It allocates no extra port, adds no Mihomo listener, and writes no
  `dev-access.json` (private Mihomo keeps `interface-name` binding and zero
  `DIRECT` outbounds). On a matching HTTPS (443) exact-host `CONNECT`, Guard
  still runs full fail-closed checks (`observeProtection`, `observeNetwork`,
  `ready`, `region`, `configHash`) first, then dials the host directly from the
  Guard process (`dialHostDirect`) over the host's ordinary routing table so
  daily Clash TUN accelerates it automatically while CLI strict Seatbelt mode
  remains compatible (Claude still only connects to `127.0.0.1:<guardPort>`).
- `isAllowedHostTargetIP` rejects loopback, private, link-local, CGNAT,
  multicast, IPv4-mapped IPv6 and non-global IPv6 addresses, allowing only
  public IPs and the Clash TUN Fake-IP range (`198.18.0.0/15`). If any DNS
  answer is disallowed, `dialHostDirect` refuses the request. A single host
  download failure returns 503 for that request only and never calls `block()`.
- Protected Claude/Anthropic/OAuth/region hosts and all non-whitelisted hosts
  remain hard-refused from acceleration and stay locked on the fixed VPS.
  Switching a two-hop profile back to single-hop preserves `via: 'host'` and
  drops `via: 'transit'`.

## Desktop 0.36.25 hardening review of 0.36.23–0.36.24 (core preview.82)

Developer-download acceleration: the `cac-<env>-dev` listener forwards any
destination through the transit, so only Guard may use it. It is always `http`
with a credential Claude cannot read: on personal cores (accessPolicy
private-v1) the engine inlet credential; otherwise (commercial upstream core) a
separate per-start credential in `private-engine/dev-access.json` (0600, single
link, bound to environment and profile fingerprint, rotated by
`beginCredentials` on every engine start, never in managed.json, argv or
output). Generating the configuration without a valid credential refuses; never
fall back to an unauthenticated or mixed listener. Upstream Mihomo 1.19.32
applies a listener's own users to loopback clients (skip-auth-prefixes only
affect the default listener); test/integration/dev-listener-auth.test.cjs proves
missing (407) and wrong (403) credentials are refused with the real binary.
controller-sandbox denies Claude reads of dev-access.json and config.yaml and
connections to `localhost:<devPort>`, also in strict CLI mode after its loopback
allow. The commercial controller socket stays upstream (no personal
authorization); Claude is denied it as before, same-UID software is out of scope.

Confirmed runs (`SetupRun`) read `desktop environments` before `guard stop`
(`beginRunStopCheck`): dedicated VSCode/Firefox, unknown or unverifiable
sessions refuse the run without stopping Guard; CLI/Cindy kinds and Guard's own
records do not block. An automatic transit follow (`setupRunAutomatic`) that is
refused leaves no failed record and keeps protection running. Backend checks
are unchanged.

`reconcileJourney` pushes a settled environment back to prepare on
privacy/VSCode/browser mismatch only while the deployed runtime and newest
preparation match this App (`backgroundRuntimeCurrent`/`preparationRuntimeCurrent`
not false). A newer App alone keeps the environment usable and offers the
one-click update (restores the 0.36.9 rule; supersedes that part of 0.36.24).

privacy-hook no longer replaces `os.userInfo().username`: Claude's Keychain
account is `$USER || os.userInfo().username` (verified in the 2.1.304 binary),
launch pins USER to the real account, and the home path shows it anyway.
Interfaces, LAN IP, MAC, UUID/sysctl/ioreg routing stay. git-guard follows
`commondir` (linked worktrees) and `config.worktree`, parses `[a.b]` headers and
same-line keys, reports unparsable headers, and covers more command-running keys;
its result says it only covers known execution entries. isolation-audit catches
git-guard read errors. The strict CLI Seatbelt test cannot run inside an
already sandboxed session (sandbox_apply EPERM); run it in an ordinary Terminal.

## Desktop 0.36.24 transit-refresh / dev-acceleration SetupRun & drift recovery (UI-only)

Core stays preview.81. Writing `managed.json` in `transit-refresh-apply` or
`dev-acceleration-apply` changes `cfg.fingerprint(c)`, which intentionally invalidates
`vscode/hardened.json`. Both flows now run through the unified `SetupRun` checklist
(`stop -> save -> prepare -> deploy -> start`) with structured `CareConfirmSheet`
confirmations instead of jumping straight to `desktop ready`, and unchanged transit
plans finish without restarting Guard. `reconcileJourney()` now transitions settled
environments back to `prepare` whenever the backend reports actual drift
(`!privacyReady || !vscodeReady || !browserReady`), and Workbench / ConnectionPage
surface a direct `重新准备并启动…` (`CareStatusAction.reprepareAndStart`) button plus
inline `CareChecklist`. `writes` in `Controller.swift` now includes `transit-refresh-apply`,
`dev-acceleration-apply`, `transit-policy-set`, and `subscription-policy`;
`region-enable`, `region-language-apply`, `protection-repair-apply`, and
`private-engine-apply` all persist `setChangeFlow("prepare")`.

## Desktop 0.36.23 Guard hot-path performance, transit refresh, probing & dev acceleration (core preview.81)

User decision (2026-11-29): keep the identity plane (final exit VPS, country, region,
account, device identity) strictly fail-closed and never auto-swapped, while removing
Guard hot-path overhead and making two-hop transport maintenance practical.

- **Guard hot-path optimization**: `runtime/private-engine.cjs` adds `inspectAsync`
  (non-blocking parallel `/sbin/route` + `/bin/ps`) and stat-verified YAML caching
  (full `fstat` inode/ctime/mtime/size/mode check, hash verified before parse).
  `runtime/net.cjs` reuses a keep-alive Unix socket pool and accepts a per-pass
  verified endpoint so `guard.routeSnapshot` and `inspectConnection` no longer run
  8–10 redundant synchronous `inspect()` forks per `CONNECT`. `guard.cjs` coalesces
  in-flight `routeSnapshot` calls across concurrent `CONNECT` bursts and uses stepped
  `/connections` polling (5→8→12→20→30→40ms). `protection-monitor.cjs` keeps
  immediate synchronous blocking on any stat/file change while running the periodic
  60s unchanged-binary full SHA256 re-hash via chunked async streams.
- **Best-IP pinning & node probing**: `runtime/node-endpoint.cjs` (`probeQuality`)
  measures multi-sample TCP loss & median RTT from the bound physical interface and
  pins the lowest-loss, lowest-RTT reachable public IPv4. `runtime/node-probe.cjs`
  provides read-only bounded `probeSource` and `transitHealth` (never leaking secrets
  or raw server IPs).
- **QUIC first-hop transit & transit-only refresh**: `runtime/private-route.cjs`
  allows `hysteria2`/`tuic` as the first hop (transit) to avoid TCP-over-TCP meltdown
  while keeping the final hop TCP-only and application UDP disabled.
  `runtime/transit-refresh.cjs` refreshes only the same-named first-hop transit entry
  (preserving the final exit node byte-for-byte, refusing `skip-cert-verify` or
  plaintext downgrades) with an opt-in `transit-policy.json` auto-follow flag
  (default off).
- **Subscription scheduled read-only refresh**: `runtime/subscriptions.cjs` adds
  per-subscription `autoRefreshHours` (`0|6|12|24`) and `refreshDue` which only
  updates cached inventories and never alters active routes.
- **Controlled developer download acceleration**: `runtime/dev-acceleration.cjs`
  (default off, two-hop private-engine only) adds a second authenticated loopback
  listener (`cac-<env>-dev`) bound to the first-hop transit for exact audited public
  developer hostnames (`github`, `packages`). Protected Anthropic/Claude/OAuth/region
  hosts are hard-refused; Guard still runs full fail-closed checks and verifies the
  transit chain on every accelerated `CONNECT`.

## Desktop 0.36.22 other AI tools through an environment exit (core preview.80)

User decision (2026-11-25): Codex (ChatGPT.app, com.openai.codex) and Antigravity
(com.google.antigravity) may leave through one independent environment's exit.
They are started by Cindy, T3, Terminal and the Dock, so `runtime/app-routing.cjs`
does not wrap launches: the user's daily Clash (TUN) matches PROCESS-PATH-REGEX
of the verified App bundle and forwards to an `http` proxy at 127.0.0.1:<guardPort>
(`cccare-apps-<env>`). One UDP REJECT per tool comes first. Only environments for
which `environment-sessions.independent` holds are eligible.

The rules live in one managed block (`// BEGIN/END CC Care app routing`) appended
to the current subscription's hook, found or registered through clash-setup with
`hookName: 'apps'` (identity `@apps`, never an environment name). Only that block is
written or removed; the user's script is never executed (a self-test runs only our
block against a stub). Plans bind every read file's hash and expire after 30 minutes;
first registration needs the client fully quit and takes a client snapshot. Never
reload Clash, change TUN/mode/find-process-mode, start or stop Guard, or widen the
match beyond the App bundle (tool child processes keep ordinary rules). Status reads
Clash's generated config to say whether the rules are loaded and reports TUN off,
non-rule mode, process lookup off, stopped Guard and tool binaries outside the bundle;
these fail open and cannot be enforced here. Personal edition only for now.
Fixture tests and a Mihomo `-t` parse prove the block and rules, not real process
matching under TUN: a user-level loopback run could not list sockets on macOS 27
(netstat was empty too), so actual matching must be observed in the root-run core.

### Tool exits (same release)

Using a whole Claude environment as a tool's exit was wrong: every environment Guard
claims the active-environment record, so starting it moved Cindy's Claude to that
node and login directory. `runtime/tool-exits.cjs` adds exits that are not
environments: `envs/exit-<16hex>` (the name prefix is the only marker) with
`exit.json` (label) and a private-engine profile. They reuse private-engine plan/apply
(country required, fail closed), get only the launchd service from deploy.plan (no
`bin/claude`, no VSCode adapter), start through `desktop-launch.ready` with the Claude
preparation check replaced, and their Guard never calls `active-environment.claim`.
environments.list and the desktop environment list exclude them; `cac run` refuses
them. Ports come from `desktop-settings.freePorts` starting at 18899 so an unsaved
environment draft and a new exit cannot pick the same ports; freePorts counts every
saved profile's ports whatever its mode (the 17902 conflict). A first preview creates
the exit and a failed or cancelled one removes the empty record; removal refuses
while a tool route uses it, then deletes only its plist (label and argument checked),
directory and its own deployment journals. Node sources are the daily clients'
cached lists and CC Care subscription caches of any environment, read as files.
app-routing lists exits first (Guard state from the launchd service) and Claude
environments as "沿用". Never let an exit appear in the catalog, T3, Cindy records
or launch admission.

Tool exits carry no exit-IP region record (`noRegion` in the private-engine plan):
Guard refuses every destination except the region providers while a region policy
exists without evidence, so Codex got 503 for everything. Country, chain and
integrity checks are unchanged.

Incident 2026-12-05: an exit's launchd job pins the program release it was written
with (preview.82); that release could not read `work` after dev acceleration `via:
'host'` was saved, treated it as non-independent and its Guard refused to start for
days (39,866 identical errors in guard-error.log). Tool exits are now outside
single-active admission (`switchCheck` returns allowed for an exit and skips exits
when checking others), and `tool-exits.start` rewrites a stopped exit's service file
to the current release first (a loaded service is never touched).

Bundle Node from the official static build (Node 22, minos 11), never from Homebrew
or from an installed App built from it: Homebrew's dylibs target the build Mac's OS
(libcares needs macOS 27 `_pipe2`) and crash on older Macs. After packaging check
`vtool -show-build` minos of node and `Resources/lib`.

## Desktop 0.36.20 commercial update check repair (core preview.79)

`runtime/app-update.cjs` had failed on every check since 50c1d1b (2026-11-15):
the request helper became an https stream but `check` still called
`response.json()`, and the manifest and signature were fetched from the asset
API URL instead of `browser_download_url` (only `/releases/download/` URLs get
the binary Accept header). Both now read bytes from the public download URLs.
`check` and `download` take injectable `get` and `publicKey` for tests only;
the shipped public key and repository stay fixed. Keep the signature, SHA256,
size, edition=commercial, stable-channel and draft/prerelease refusals. An
installed version equal to or newer than the public one is "up to date", not an
error. Releases before 0.36.20 cannot update through the App and need one
manual install. Verify the updater against the real public release with the
real code path (not a hand-written fetch) before publishing: a script that
re-implements the client proves nothing about the client. test/app-update.test.cjs
fakes the response as a stream, like the real getter.

## Desktop 0.36.31 Firefox auto-update switch is a profile preference (supersedes the file in 0.36.20)

Incident 2026-12-20: the dedicated Firefox kept downloading updates although
CC Care had "turned them off": 162.0.1 was downloaded and staged 40 seconds after
the browser started, and applying it at the next launch swaps Firefox.app from a
process descended from CC Care (macOS App Management may refuse that and show a
"prohibited from modifying system settings" notice). Cause, read from the installed
Firefox 161's own UpdateUtils.sys.mjs: `PER_INSTALLATION_PREFS_PLATFORMS = ["win"]`,
so `update-config.json` is Windows-only; on macOS `app.update.auto` and
`app.update.background.enabled` are ordinary profile prefs with default true. The
0.36.20 module wrote a file Firefox never reads there.

`runtime/firefox-updates.cjs` now takes the environment profile and edits only those
two lines of the dedicated profile's `prefs.js` (never the protected user.js, which
the deployed Guard compares byte for byte; the protection monitor only checks its own
BROWSER_KEYS). `browser.prepare` applies the default on every preparation (after
`prepareCache`), skipped when the user chose `allow`; enable/disable need the dedicated
browser stopped (data-access lease + `ensureStopped`) because Firefox rewrites
prefs.js on exit. A profile that does not exist yet is never created (it would be
refused as unowned); the first preparation applies the default. A staged update that
was downloaded earlier is only reported; Firefox still applies it at its next start.
The everyday Firefox is a different profile and is not managed. Verify against a new
Firefox major: re-read UpdateUtils for the platform list before trusting this.

## Desktop 0.36.20 Firefox automatic updates off by default (core preview.79)

User decision (2026-11-21): CC Care disables Firefox's automatic updates by
default; the user can turn them back on. An update replaces the browser program,
which the protection treats as a program change (CC_PROTECTION_BROWSER_PROGRAM).
`runtime/firefox-updates.cjs` reads and writes only `app.update.auto` and
`app.update.background.enabled` in Firefox's per-installation `update-config.json`
(~/Library/Caches/Mozilla/updates/Applications/Firefox/ for /Applications/Firefox.app;
names and rules from Firefox 160's UpdateUtils). The dedicated window and the
user's everyday Firefox share that install, so both are covered. Never edit
Firefox.app or distribution/policies.json (signature), use administrator rights,
touch profiles, or guess another install location (only /Applications is
verified; other paths report `unsupported`). An unreadable or malformed file, or
a policy that fixes the setting (policies.json, managed or system plist), is
never overwritten and is reported. `applyDefault` runs as a workflow step after
`browser configure`, never fails the run, and respects the user's earlier choice
(`~/.cac/firefox-updates.json`, choice allow|block); explicit enable/disable
from the Claude and browser page set that choice. Turning updates off does not
cancel an already staged update, which still applies on the next Firefox
restart; the UI says so. Manual updates keep working and then use the normal
browser-program recovery. Tests use temp homes; never write the real file in a
test. Real Firefox behavior (no background update after the switch) is observed
on a Mac, not proven by the fixtures.

## Desktop 0.36.19 Cindy/CLI region leases do not block updates (core preview.78)

Follow-up fix to 0.36.16: live Claude CLI / Cindy sessions under exit-IP
region protection and verified privacy also hold `region/sessions` leases with
roles `claude`, `claude-child` and `privacy-process`. `environment-sessions.hasNonCliBlocker`
now exempts `cli`, `cli-child`, `claude`, `claude-child` and `privacy-process`
consistently across `Controller.swift` (`consumePreparationCheck`),
`private-engine-runtime.cjs` (`prepare`) and `private-engine.cjs` (`applyLocked`).
`strict-container.cjs` explicitly tags its region lease as `strict-container`.
VSCode (`vscode`, `vscode-window`, `vscode-host`, `vscode-launch`), Firefox
(`browser`, `browser-launch`), Guard (`guard`, `guard-service`, `private-engine`),
`strict-container`, `unknown`, `serviceLoaded: true` and empty/malformed busy
session reports still fail closed.

## Desktop 0.36.16 Claude CLI sessions do not block updates (core preview.77)

User decision (2026-11-19): Claude running in a terminal or in a local host
(Cindy, recorded as `cli`/`cli-child` sessions) no longer stops a confirmed
setup or update run. This supersedes, for those two kinds only, the 0.32.11
preflight and the 0.36.8 "open dedicated windows stop the run" sentence. The
backend never required them stopped for preparation or deployment; they reach
the network only through Guard's inlet, so while Guard is stopped their
requests fail and never take another route. Already running sessions keep their
old release until restarted. VSCode, Firefox, a loaded Guard, strict containers
and unknown or unverifiable sessions still block, in the UI preflight and in
engine adoption (`private-engine-runtime`), and a malformed session report
stays busy. The confirmation (`DesktopText.runKeepsClaudeTasks`) must say that
these tasks pause networking for about a minute. Other writes that already
required stopped CLI sessions (program versions, protection repair, archive)
are unchanged.

## Desktop 0.36.15 node addresses reachable from the bound interface (core preview.76)

Incident 2026-11-19 (docs/2026-11-19-后台保护故障复盘与待办.md): a two-hop
route kept failing because the pinned transit address was unreachable from
en0. It had been resolved through 1.1.1.1, which is not reachable from en0 on
that network: the query, and earlier isolated tests without interface-name,
went through daily Clash's TUN. AnyTLS and interface-name were not in conflict;
never drop interface-name for a protocol on such evidence.

node-endpoint resolves a node SERVER domain from the selected interface
(source-address binding, macOS scoped routing) via AliDNS, DNSPod and
Cloudflare JSON DNS over verified HTTPS. Any private/reserved answer stops.
Candidates get one TCP connect from that interface and only a reachable one is
pinned (UDP-only nodes take the agreed address). Pins name their resolver; old
Cloudflare pins stay valid. Still no system DNS, no TUN path, no runtime
re-resolution or automatic address change; Claude DNS stays on the fixed node.
These domestic resolvers see only proxy server domains, never Claude traffic.

`private-engine.outerReachable` tests the first hop (the transit on two-hop
routes) the same way. desktop ready reports `CC_ENGINE_OUTER_UNREACHABLE` before
starting/rechecking, and Guard records `outer-unreachable` on a transient
unobserved connection. Both change explanations only, never admission.
Each Guard check has an outer time budget and transient failures retry; exit
probe TLS handshakes time out. `POST /_cac/check` asks a running Guard to
recheck itself and requires the `X-CC-Care-Check` header so web pages cannot
trigger it. Country, chain, integrity, network change and expiry stay
fail-closed. Route tests on a Mac with TUN must bind the physical interface
(`nc -b en0`, `localAddress`, interface-name) and check `route -n get <ip>`.

Build rules for agents are in scripts/AGENTS.md: environment failures
(sandboxed iconutil, codesign, hdiutil, /bin/ps, missing CAC_GO, preloaded
NODE_OPTIONS) are rerun outside the restriction, never worked around by copying
old artifacts or adding fallbacks to the build.

## Desktop 0.36.14 node change page (UI-only)

Core stays preview.75. A built-in proxy node change is edited on 连接与保护 ›
更换出口节点. While the private connection differs from the saved one, one
bottom bar shows the old and new route with 放弃 and 保存并重新启动…, which uses
the same `desktop-save-restart` confirmation and run as 0.36.13; the page then
shows that run's checklist. The workbench review action opens this page for a
pending node change. External Clash mode keeps its own migration panel.

## Desktop 0.36.13 one checklist for every confirmed run (UI-only)

Core stays preview.75. Built-in proxy setup has one page shape (`focusedSetup`
for every private-backend environment); only external Clash mode keeps the
step-by-step journey. `SetupRunRecord` is presentation of one confirmed run:
its steps, where it stopped (`failed`, set when `setupRun` leaves a step
unfinished, including refusal and cancel) and `finished` (only after a passed
`desktop ready` for the same environment). It grants nothing, is cleared on
environment change and is never persisted. `CareChecklist` renders it on the
workbench card (in place, folding back after finishing), the setup page and the
node page. `desktop-save-restart` adds stop (when running) and save of the
current private preview to the run; it needs a current, unchanged preview and
the same confirmation listing every step. Every command keeps its
own backend checks; nothing starts before the confirmation.

## Desktop 0.36.11 parallel independent environments (core preview.75)

User decision (2026-11): environments on the built-in private engine may run at
the same time so local hosts (Cindy) can pin different tasks to different
accounts. `environment-sessions.independent(n)` is the only test: guarded mode,
private-mihomo engine, requireTun false, and no networkPolicy, proxyClientBinding
or developer bypass; unreadable profiles are not independent. switchCheck skips
another environment only when both target and that environment are independent.
Shared Clash/TUN/global-DNS environments keep one-environment admission in both
directions, as do unknown lease records. Same-environment rules, region, privacy,
route freshness and per-launch admission are unchanged; distinct port triples
remain enforced at creation and preparation. Each Guard also writes
`active-environments/<env>.json` (0600, schema 1) and removes only its own; the
legacy `active-environment.json` names the latest claim and, when its Guard
closes, moves to the newest still-running Guard. Unreadable per-environment
records are reported as invalid, never as stopped.

## Desktop 0.36.6 private backend authorization (core preview.73)

Personal component 1.1.0 advertises accessPolicy=private-v1; keep legacy 1.0.0
and commercial profiles readable without silently adding/removing policy on
startup. Explicit preparation pins the candidate policy with its path/hash;
rollback restores all three. New private starts rotate separate controller and
inlet credentials in owned 0600 access.json, bound to profile/executable.
Never put credentials in profiles, argv, client proxy URLs/settings, logs or
diagnostics. Generated config is private and contains them. The backend sandbox
denies reads/writes of these two known files; this is not whole-editor isolation
or protection against arbitrary same-UID/root software.

The personal Unix router now authenticates and creates a 0600 socket. Managed
control requests allow only the four Guard GET endpoints and exact-path,
bounded certificate config PUT with force=true. Keep real evidence and explicit
certificate trust; no arbitrary reload body, restart, upgrade or fake responses.
The private inlet is HTTP with per-start authentication; Guard and exit probe
supply credentials internally. No SOCKS/application UDP inlet is enabled; node
protocols including outer QUIC stay supported. Never reduce exit checks/TTL or
claim the unchanged public Guard inlet is a strict process allowlist. Add no
local exposure-check page, button or command (user explicitly excluded it).

Verify actual unauthorized management/proxy refusal, scoped reload, real TLS
and connection chain, rotation, denied file reads, legacy migration/rollback
and artifact integrity. Host-local fixtures substitute scoped-route observation
and trust only their fixture CA; they are not physical routing, ISP, OAuth or
scanner acceptance. See macos/个人版网络组件构建.md.

## Desktop 0.36.6 personal network component (core preview.73; prepared as 0.36.5 on its branch)

Personal builds compile CCCareNetworkCore 1.0.0 from the verified v1.19.32
archive using pinned Go 1.26.8 and vendor/personal-engine/branding.json. Only
CLI branding/build version changes; protocol and internal chain identities stay
unchanged. Build outputs/caches live under .build, never replace vendor/mihomo
or an installed App. Source/build materials stay in the owner's checkout for
private personal use; attribution remains in the personal App. This is an
explicit personal-use exception to the public distribution source layout below.
Commercial packaging retains the upstream binary, full sources and notices.
Never distribute personal builds or claim invisibility from a changed hash.

runtime/engine-artifact.cjs accepts only the legacy mihomo identity or the
reviewed personal component. Preserve exact executable/hash binding, stopped
sessions, explicit preparation, immutable snapshots and rollback. Never adopt
a new edition on startup or rename on-disk environment/service ownership.
UI-only preservation rejects mixed component identities. Verify reproducible
build, personal/commercial packaging, tamper refusal and actual preparation
child/rollback. Isolated wire tests do not establish scanner, real ISP, OAuth
or target-Mac acceptance. See macos/个人版网络组件构建.md.

Start with README.md, macos/后台运行与Clash客户端.md and docs/deployment/DEPLOY_MACOS_CLASH_VERGE.md. This is a development
edition based on cac 1.5.7, with a separately implemented Guard module. Use
`bin/cac.cjs` or the npm `cac` entry, not legacy commands, for managed profiles.

## Architecture

- runtime/config.cjs: versioned per-environment profiles and private atomic files.
- runtime/net.cjs: HTTP/HTTPS/SOCKS CONNECT, controller API and TLS exit probe.
- runtime/guard.cjs: blocked-on-start state machine, live chain correlation,
  freshness expiry and active connection cleanup.
- runtime/launch.cjs: pinned environment, VSCode binary contract, stdio/signals.
- runtime/deploy.cjs + release.cjs: JSONC/script patches, private release snapshots,
  deployment journal, ownership-aware rollback and user launchd service.
- runtime/discover.cjs: read-only local discovery and redacted diagnostics.
- runtime/vscode.cjs + vscode-host.cjs + vscode-facade.cjs: experimental private
  local VSCode instance and extension copy, scoped API facade and host preload.
- runtime/network-policy.cjs: shared Verge/runtime DNS and IPv6 policy, generated
  configuration drift detection; DNS is global, only one environment owns it.
- runtime/dns-check.cjs and system-network.cjs: bounded UDP/TCP diagnostics,
  redacted comparison and read-only macOS service inspection.

## Verification

The desktop distribution uses certificate-free local ad-hoc signing by the
user's choice. Read macos/本地签名与分发.md. Use scripts/sign-mac-app.sh:
sign native components before generating the resource manifest, then sign the
outer bundle. Do not create Keychain certificates, require Developer ID or
notarization for this route, or disable Gatekeeper. Ad-hoc signing does not
establish publisher identity or automatic trust on another Mac.

Use Node.js 22+. Install with `npm ci --ignore-scripts`.

```
npm run check
npm test
CAC_MIHOMO='/absolute/path/to/verge-mihomo' npm run test:integration
npm run pack:release
npm run test:package
```

The integration test runs an isolated core and local TLS/proxy fixtures. It does
not modify the active Verge profile or test system TUN. Tests marked skipped
are not passes. Target Mac login, real Claude requests and actual TUN acceptance
must be reported separately. No synthetic test may set target acceptance true.

## Deployment contract

The user's deployment request authorizes normal setup. Inspect the machine,
select the exact node/country with the user, generate the plan, then perform
scoped deployment. Do not repeatedly ask for approval already granted. Ask only
for missing node/country or other choices that cannot be inferred safely.

Preserve existing subscriptions, rules, hooks, permissions, credentials and
sessions. Explicitly select Verge/Rev or Clash Party and discover that client's actual version, controller, profile and config paths. Do not guess
ports or replace an existing script. `deploy apply --script` appends a managed
block to the actual persistent script; it does not register a newly invented
script in Verge or reload the app. The desktop 0.14 clash-setup module separately
previews and journals schema-checked registration; it requires the client GUI
to exit before any registry write and never silently reloads or quits it. Verify the script's real attachment and the
running listener. Start the service explicitly after reloading Verge.

Never print controller secrets, OAuth data or proxy passwords. Secret import
copies only the selected controller secret into a private file. Do not copy
this development computer's accounts, secrets or local configuration.

The default protection covers managed HTTPS CONNECT traffic, not raw sockets,
all child-process networking or external login browsers. Native privacy is
opt-in after per-binary offline verification; read docs/protection/DEVICE_PRIVACY.md and do not
skip it when deploying device-fingerprint protection. Strict OS firewall, hidden dialer
chains, automatic failover and remote extension hosts are not supported here.
Do not enable bypassPermissions, browser MITM, false health-check responses or
identity cleanup as a deployment convenience.

runtime/privacy.cjs and privacy-hook.cjs implement per-binary attestation and
verified JavaScript/selected-command privacy, not kernel-wide identity hiding.
Do not enable legacy hooksVerified or copy another Mac's verification record.
Preserve reports that show zero application reads during --help: self-tests
are not authenticated request payload audits or real VSCode panel acceptance.

For extension-host protection read VSCODE_PROTECTION.md. `vscode configure`
only configures the backend; `vscode harden/open` prepares a separate local
window. Never modify the user's installed vendor bundle, trust an unreviewed
extension hash, silently add other extensions, or mark a source/VM harness as
real GUI acceptance. The offline GUI trial failed because Electron's own
sandbox could not initialize inside the outer IP-denial sandbox; retain that
failure. Do not disable Electron sandboxing to manufacture a passing result.
Close the dedicated window before changing or rolling back its adapter.

Read docs/protection/NETWORK_PROTECTION.md for DNS policy selection and IPv6 handling. Do not
silently discard existing DNS policies or fake-IP filters, introduce a direct
fallback, or assume LAN DNS is hijacked on macOS. Acknowledged direct bootstrap
is an explicit exception even in strict DNS mode. Network policy deployment
does not modify macOS services or browser DNS; record and restore those settings
separately if the target deployment includes them. A selected resolver query is
not the same as macOS system resolver or browser acceptance. Never label a
generated YAML check as proof of all runtime DNS paths.

All service paths are local absolute paths. Runtime snapshots are content
versioned; retain them for rollback. Stop a service before rolling back or
removing its plist. A process supervisor restart is not proof of a safe route.
Guard launchd jobs must use explicit Interactive scheduling and the real runtime
executable for Program and ProgramArguments[0]. The old Python Guard on a target
Mac recovered with this combination after dyld startup delays; do not replace
that deployment with a Background template or /usr/bin/python3 launcher. Preserve
the existing check deadlines. A changed plist needs reload, not just kickstart.
Never restore backups over newer unrelated work; rollback rejects conflicting
owned edits. A stale deployment.lock after a crash requires verifying its PID
and journal before manually removing it.

preview.5 adds runtime/browser.cjs and BROWSER_LOGIN.md. Configure an owned Firefox
profile explicitly before hardening; never import personal browser profiles or log
OAuth URLs. The local GUI mode now proves real activation and panel creation with
Electron sandbox intact, but uses an HTTP reject proxy rather than OS isolation.
The Firefox fixture tests selected URL loads, WebRTC and local callback; do not
claim full DNS/UDP capture, real OAuth acceptance or account unlinkability. Keep
the older outer-sandbox failure evidence. No real login was performed.

## Desktop branding and lifecycle

Ship `dist/CC Care.app` (executable `CCCare`) and `CC-Care-<version>-macOS-arm64.dmg`.
CC Care is proprietary (see Desktop 0.33): source archives are internal backups
(`*-internal-source.tgz`), never public downloads. Preserve old artifacts and never delete or
replace a running legacy CAC app as an incidental build step. Retain
`local.cac.desktop`, `.cac`, `CAC_*`, `cac` commands and existing service labels;
renaming those internals would break data ownership and deployment recovery.
Do not run both old and new interfaces against the same state.

Quitting the UI must preserve the independently deployed Guard. Explicit stop
interrupts managed connections but does not restore system DNS/IPv6, remove
accounts or imply full-system offline isolation. Report lifecycle and route
freshness separately. Keep the selected Clash core/TUN running while in use.
Client switching is not a live handover: close dedicated sessions, stop Guard,
restore old client deployment with conflict checks and reload the old client,
then configure the selected new client and reprepare/redeploy/reload/check.
Do not mix one client's controller secret, script or profile with another.
Party overrides must be proven associated with the current subscription, and
manual reload is still required. Smart/automatic route behavior needs separate
validation; unsupported or unverifiable chains fail closed. No Party GPL source
is imported. Keep package checks, local fixtures, actual TUN and real OAuth as
separate evidence.

## Desktop 0.11.0 first-use plugin acquisition

The target App includes its own Node runtime. Users do not need Homebrew, Node,
source code or Codex for normal deployment. Offer a supported official VSIX
download (currently pinned macOS arm64 2.1.304) into the managed private cache.
Keep source/version details and retry available; never write the ordinary
VSCode extensions directory, downgrade its installed extension or automatically
switch an existing protected profile when a file downloads. Official vendor
payloads are acquired by the user on target and must not be included in the
App, source archive, tests or distribution. Preserve vendor license/notices in
the acquired cache; the project MIT notice does not relicense them.

A successful download is file preparation only, not binary privacy verification,
VSCode hardening, deployment, fresh Guard route or real login acceptance.
Existing profile changes require preview/apply and reprepare/redeploy. Unknown
versions/content stop; compatibility releases follow review and regression
checks, not automatic vendor latest. Do not bypass TLS or hashes for network
failures. Keep first-use network requirements explicit and never use Claude
account/OAuth requests as downloader acceptance.

## Desktop 0.12 navigation and staged changes

The five primary sections are Workbench, Connection/Protection, Claude/Browser,
Backup/Restore, and Settings/Help. Keep old internal route aliases usable; do not
rename on-disk ownership or service identities with UI labels. ProductNavigation
keeps a searchable function directory so detailed tools remain discoverable.

Configuration drafts and change-flow steps are persisted separately per profile.
A saved profile still requires executable verification, VSCode/browser preparation,
deployment, manual Clash reload and fresh route verification. Never auto-reload
Clash as a visual convenience. Completing an earlier step must not mark later
steps complete. Keep launch gates for draft and unfinished change flows aligned
across VSCode, CLI and menu-bar actions. Preserve safe backup conflict checks.

## Desktop 0.13 provider routing

nodeProvider scopes a concrete expectedNode to one Mihomo provider; ordinary
profiles omit it. Provider routes use the generated cac-<env>-exit singleton
Selector and empty-fallback REJECT. Read /providers/proxies separately from the
global map; refuse missing, ambiguous, colliding or unsupported sources rather
than guessing ownership from a display name. Never flatten provider node secrets
into diagnostics. Validate the generated group, selected member, live inlet and
actual connection chain. Treat cached inventory and real exit checks separately.

The extra-source script preserves airport rules/DNS/TUN and applies the explicit
Reality MLKEM fix only to that provider. Export only to a new file. Existing old
Guard markers/DNS references require reviewed migration before deployment; do not
execute user JavaScript in the installer or use text indicators as authority to
remove arbitrary script logic. DNS remains a separate global policy decision.

## Desktop 0.14 guided client setup

Ordinary users do not supply or confirm script associations. clash-setup previews
and verifies them: reuse Verge per-subscription hooks, create missing/scoped ones,
and register a separate profile-scoped Party hook after existing ISP overrides.
Preserve subscription URLs, comments, metadata and global logic. Global Verge
Script must not be copied and run twice. New registry writes and restoration
require full client exit because in-memory config caches can overwrite disk.
Journal original bytes, reject stale plans/symlinks/conflicts, and support recovery
before managed.json exists. Registration is never route readiness. Manual hooks
remain advanced and still require real association validation.

Script previews use private per-profile files with SHA256 references. Do not put
raw user scripts (which may include subscription credentials) in command output,
operation-output logs or UserDefaults. UI readers enforce owner/mode/hash/path and
show actual complete before/after content for connection and outlet phases.

## Desktop 0.15 unified configuration journey

First-use and later edits render the same configurationJourney components. The
configured flag means a profile exists, not successful setup. Durable workflow
completion carries the exact prepared profile fingerprint; dashboard setupEvidence
reads actual managed script contents and deployment journals without mutation.
Registration-only records, rollback, missing blocks, changed nodes and interrupted
writes never imply an applied outlet. Completion needs a fresh matching background
Guard response and prepared program checks. Remembered pages cannot advance phases.
Preserve the first-use/change origin and per-profile drafts while resuming. Opening
a completed installation for edits must not restart setup merely because Guard is
offline. Keep CLI, VSCode and menu-bar gates aligned; never infer OAuth acceptance.

Ordinary client hookup is automatic after review. Adding a separate ISP subscription
is still a manual script export/import tool and must be labeled accordingly. Keep
full scripts, comparisons, advanced fields and backup/recovery reachable.

## Desktop 0.15.1 client reload and subscription scope

Give concrete client-specific instructions: Party Core Settings -> Restart Core;
Verge Subscription -> current card -> Use (force reactivation). A raw core
controller PUT of the old generated YAML is not script regeneration. Never call
Party's Global Enable switch a reload; owned cccare_<16hex>.js hooks must remain
subscription-scoped. Reject scope expansion at bind and live binding validation,
while preserving user-owned global ISP hooks. Do not confuse ChatGPT's AI selector
with the dedicated cac-<env> listener or silently switch the user's daily node.


## Desktop 0.16 dedicated proxy and incident recovery

`private-engine.cjs` owns a separate pinned Mihomo process with TUN disabled.
This restriction applies only to that additional process: users retain normal
Party/Verge TUN operation and freely selectable ISP candidates in daily groups.
Do not remove those choices as a substitute for diagnosing TUN failures.
Dedicated DNS and process state do not replace actual system/browser/ISP evidence.
Never switch this user's working network during chat-driven tests. Use local
isolated fixtures; actual TUN acceptance requires a separate controlled window.
`client-snapshot.cjs` captures a complete private baseline before new registration.
The Party repair planner is opt-in, saves a snapshot, requires full Party exit,
preserves subscription groups and only adds an owned subscription hook. It never
silently modifies active clients, chooses daily nodes, restores a full old snapshot,
or marks the incident resolved. Dedicated profiles must finish privacy/plugin/
browser preparation and deploy before launch; an available engine is not readiness.
The bundled Mihomo and its matching source archive retain their separate GPL-3.0
license and provenance. Do not change the user's installed App as a build side effect.


## Desktop 0.17 no implicit global changes

Read macos/0.17安全评估与接入说明.md. Ordinary desktop setup/profile edits/
deployment reject global DNS/IPv6 input or inherited global policy; never silently
drop it. Advanced explicit CLI network-policy deployment remains separate.
Keep private DNS, identity hooks, region, browser handoff and VSCode hardening;
none establishes container isolation. Guarded Claude CLI/plugin backends use
a narrow macOS sandbox denying the selected Unix/HTTP controller, permitting
normal development traffic. Never fall back on sandbox failure. Literal socket
paths and loopback TCP need actual refusal tests, not valid SBPL alone.
Never apply en0/gvisor/DNS values as universal defaults. Preserve working live
Party settings; builds and fixtures must not modify clients or install the App.


## Desktop 0.18 one node selection

First use defaults to the private backend in the node step. The wizard and
advanced private connection tool share the controller's single node/country
and typed ConnectionDraft. Never embed a second node selector in preparation.
Preview/apply must bind the exact source file hash, source identity, selected
node, interface and MLKEM flag. Unsupported nodes remain explained, never
silently downgraded to the shared backend. Compatibility hookup is explicit.
Private readiness does not require the daily Clash controller or current live
provider inventory. Saved origin metadata is provenance, not current readiness.
Changing or refreshing a private node requires a new engine plan; ordinary
software-only edits retain their separate profile plan. Persist drafts per
profile, invalidate stale previews, and retain incomplete preparation/deployment
gates across a restart. Saving a connection cannot imply verified protection.
Builds and UI fixtures must not install the App or modify active proxy clients.


## Desktop 0.18.1 setup handoff

A reviewed private-engine plan must also persist the selected Claude binary;
include the binary path in the preview's GUI binding. Never hide a missing
saved binary by treating a staged software path as committed proof. Keep strict
ensure-environment comparison. The first-step repair is explicitly previewed,
limited to private workflows with no completed steps, source-hash checked,
node/country preserving and transactional. Restart every verification under the
current runtime; do not rewrite a stale workflow's implementation identity.
Test the actual ensure-environment child command, not only Swift state mocks.


## Desktop 0.19 menu bar and status observation

The app-level monitor owns read-only polling independently of the main window.
Closing the last main window hides the Dock presence but preserves the menu
item and status monitoring. Quit terminates the UI and menu item; it never
implicitly stops the separately deployed Guard. Stop remains explicit. Window
lifecycle code must not touch the service or proxy settings. Keep app termination
blocked during unfinished UI writes.
Use desktop live-status for bounded local observation with service PID matching,
actual observation time and retained failure reason. No exit probes, automatic
restarts or route changes as part of UI refresh. Reject stale poll results after
foreground commands/profile changes. Workbench, details and menu share one
presentation decision; old blocked/ready snapshots become unknown when stale.
Never extend Guard TTL or interpret a menu item as proof of route readiness.


## Desktop 0.19.1 native menus and full-App startup

0.18.1 crashed on macOS 15 in a repeating SwiftUI MenuBehavior render stack;
0.19.0 reproduces a startup spin in MenuBarExtraHost.updateButton. Do not put
TimelineView, an observed SwiftUI view graph, or dynamically rebuilding commands
inside the menu bar. CareStatusMenu owns fixed native NSMenuItem objects, applies
snapshots asynchronously and suspends changes while tracking a menu. Closing and
reopening the last window must preserve a live action for WindowGroup recreation.
A standalone lifecycle test is insufficient: compile the exact production App
scene with an isolated model, launch its real bundle and verify window appearance,
main-run-loop heartbeats, actual NSMenu tracking and reopen after last-window close.
No test may start real Guard, modify user profiles or switch networking. Keep
baseline hang/crash evidence. This UI-only patch preserves core preview.19 and
existing backend/plugin attestation; do not re-deploy protection merely to test UI.

## Desktop 0.19.2 stop at the point of deployment

Deployment must expose an explicit stop action beside the apply button and in
the page header. Ask for confirmation, preserve drafts/preparation/preview, and
never auto-stop services or close user sessions. A running-service rejection
must name this reachable action. Keep the core service-stopped gate intact;
UI status alone is not permission to write. Test with an empty command sink.

## Desktop 0.19.3 per-request refusal and backend updates

Unsupported CONNECT input (including literal IPs used by third-party IP-check
pages) must be refused before upstream dialing without invalidating a verified
route or killing unrelated tunnels. Keep profile, actual chain, route failure
and expiry checks fail-closed. Refusal is not proof that a site cannot see the
proxy exit IP. Do not run third-party pages that auto-probe Claude on restricted
test nodes. Keep service-stop idempotent only for positively confirmed absence.
A UI update does not replace the pinned deployed runtime. Expose an explicit
background update preview when an owned older runtime is detected; never
auto-stop/redeploy or erase preparation to make an update appear applied.

## Desktop 0.19.4 launcher and extension update ordering

Never update only the service and backend wrapper when a private extension seals
its wrapper hash. Runtime updates must synchronize preparation before deployment,
and private extension IDs must bind their exact runtime entry. Keep old extension
copies immutable and all integrity checks strict. Private-engine success and
confirmation messages must not instruct Clash reload. A failed command must not
render a previous success message as its error. Preserve node and account state.

## Desktop 0.19.5 compiled backend dependencies

Native Claude Bun cannot resolve some bare package imports from an external
preload, even when core/node_modules exists. Use the allowlisted dependency
loader with exact adjacent bundled entry paths; never NODE_PATH, global package
fallback, or removal of profile/region validation. The native offline verifier
must load a synthetic full profile so cfg.load transitive dependencies execute.
macOS deny-network sandbox cannot spawn /bin/ps needed by production leases;
keep API/dependency sandbox checks separate from production lease acceptance,
and never remove the real launch binding. CLI/VSCode real prompt acceptance must
be measured separately from --help, UI opened, and fresh Cloudflare exit checks.

## Desktop 0.19.6 native process start evidence

/bin/ps is setuid and cannot be spawned from sandboxed Claude Bun. Keep the
controller sandbox and region process leases; packaged runtimes must include
a locally signed ordinary-permission libproc helper for stable PID birth data.
If an installed helper fails, refuse rather than downgrade to an unverifiable
PID. Accept real CLI/VSCode only after their actual sandboxed native backend
starts, not just the unsandboxed Node or --help API fixture.

## Desktop 0.19.7 Claude panel and integrated browser scope

The generic VSCode integrated browser is not the protected Claude webview or
dedicated Firefox. Keep this boundary visible on the workbench and login pages.
Never advertise http.proxy, interface locale or TZ as whole-editor isolation.
The owned Claude webview bootstrap disables RTC constructors, aliases and exposed
RTC transport APIs before vendor scripts. A failure blocks the vendor document.
Keep workers/frames and external resource CSP restrictions. Panel proof comes
from the real renderer when vendor code acquires its unchanged VSCode bridge
contract; bind it to the latest per-document token and filter it from vendor
messages. Do not call panel HTML assignment or host activation renderer proof.
Real GUI fixtures keep Electron sandboxing, disposable account-free directories
and rejecting proxies; this still does not prove OS network isolation. Preserve
separate DNS/UDP, actual ISP and authenticated acceptance results.
VSCode may migrate extensions.autoUpdate=false to "off". Accept only these two
explicitly disabled encodings; never accept true/on/onlyEnabledExtensions or
missing values. Reinspect the prepared profile after the real editor starts.

## Desktop 0.20 independent environments

Fresh environment creation is distinct from legacy profile import and changing
an existing node. Use environments.create with a friendly label; allocate a new
opaque env ID and exclusive private directory, never reuse legacy identities or
copy accounts, cookies, browser data or verification records. Label changes must
not change identity, profile fingerprints, process addresses or service labels.
Catalog creation provenance is not evidence of the current login state.

Keep recoverable drafts visible across restart and blocked switching. Archive
preserves data, rejects active/unknown sessions, and shares a lock with runtime
admission. Restore never starts programs or logs in. Single-active admission is
enforced across processes at managed CLI, Guard, VSCode and Firefox entries;
same-environment sessions may coexist. Unknown ownership blocks conservatively,
and selecting an environment cannot silently stop or retarget existing windows.
Use reachable owner-view/explicit stop actions with actual fresh rechecks.
Preserve existing work profiles and legacy directory permissions without silently
chmodding them. Never claim per-environment state is whole-Mac isolation or
account unlinkability. Real registration, OAuth and account-ban outcomes are not
part of automatic environment creation tests.

## Desktop 0.21 account and context isolation

Managed guarded entries pin both CLAUDE_CONFIG_DIR and the supported vendor's
CLAUDE_SECURESTORAGE_CONFIG_DIR to their own directory. Strip inherited auth,
provider and secure-storage overrides, and reject explicit project/settings
redirection instead of silently modifying user files. Shared source files,
project settings, hooks, MCP credentials and OS tools remain separate concerns.
Known state roots and custom memory locations must not point at another env.

Account binding is explicit, local and per environment. Use the studied native
auth status command under deny-network/no-write constraints; never return raw
stdout, tokens, complete account emails or keychain contents. A local status is
not server-side validation or expiration/revocation proof. Existing logged-in
profiles require review before binding; no automatic acceptance, login, logout,
account copying or keychain reset. Rebinding requires a fresh preview and
stopped dedicated sessions, without stopping an existing user's windows.

Startup checks do not prove every later request uses that identity. A first
onboarding process can continue after login; in-session login or configuration
changes require close/recheck/reopen. Keep this boundary visible and preserve
unbound/signed-out recovery paths. CLI/VSCode share the same env's Claude data;
Firefox web sessions have independent authentication and are never inferred
from the CLI login. Synthetic A/B/A fixtures are not real multi-account or
OAuth acceptance. Ship Desktop0.21.0/core preview.22 with clear account guidance.


## Desktop 0.22 embedded proxy independence

Default setup uses the bundled private Mihomo. External Clash installation,
client selection, TUN, override hooks and reload are optional import/compatibility
concerns, never requirements for local node-file setup. Shared-client mode keeps
its explicit gates and recovery instructions. Choosing another optional import
client cannot retarget the active private node or create a configuration draft.

Source review reads the remembered local file without downloads or mutation.
Explicit refresh preserves the exact node, country, ports, binary, identity and
MLKEM decision. Missing, ambiguous or unsupported nodes stop, never fallback.
Preserve the 24-hour reviewed-source deadline, stale preview/inode guards,
shared data leases, stopped sessions and explicit reprepare/deploy gates.

Private Guard samples physical interface/address/scoped route signatures and
blocks old CONNECT pairs on observed change or long polling gaps. Network
generation tokens prevent stale asynchronous probes from restoring readiness.
Only a fresh check of the same pinned node/interface can restore; no automatic
node, interface, daily-Clash, DIRECT fallback or engine restart. This is bounded
polling/admission protection, not OS packet filtering or proof of immediate
network-change interception. Keep real TUN, sleep/Wi-Fi and target-Mac evidence
separate from deterministic fixtures. Never switch the user's live network
to manufacture coexistence acceptance during this chat.


## Desktop 0.23 direct subscription import

`subscriptions.cjs` downloads only on explicit add/update, using transient stdin
for secret URLs, private per-environment records and bounded validated input.
HTTPS public IPv4 transport is standard; explicit HTTP 127.0.0.1 plus a port is
the local Sub-Store exception. Reject private-address DNS results, cross-origin
redirects, oversized responses and invalid TLS. Never use system/env proxies,
third-party converters, subscription scripts, rules, DNS or TUN configurations.
Initial subscription-host DNS uses the current system network and is a stated
bootstrap boundary, separate from protected Claude DNS. Existing TUN/VPN may
still affect underlying routing; do not claim physical bypass.

Only node lists enter caches; import success does not imply supported transport,
ready Guard, OAuth or real Claude acceptance. IPv4/TCP node validation stays
strict. Updating the cache never retargets the running saved copy or renews its
24-hour deadline. A subscription-origin engine plan must use a recently fetched
local source and cannot extend beyond its download age. Exact-node review,
stopped-session and reprepare/deploy gates remain required. Failed downloads
keep prior cache; competing commits reject stale records. Never log URL paths,
queries, raw download errors, tokens or node credentials. Backups/portable user
data do not implicitly include subscription credentials; keep that explicit.


## Desktop 0.24 import provenance and outer QUIC

The three primary source cards (subscription, Verge, Party) change only import
browsing, not the runtime backend or the saved connection. NodeImportKind is
per-environment presentation state, separate from proxyClient and ConnectionDraft.
Private plan inputs bind actual source bytes/provenance and exclude unused
external-client browsing settings. Source reads never update draft hashes or
clear a selected node automatically. Loading a list is explicit; stale source
results are rejected, changed hashes invalidate previews, and known changes
remain visible while browsing another source. Shared-client runtime is an
explicit advanced mode, never inferred from choosing a Clash source card.

UDP node policy lives in udp-nodes.cjs and is shared by all source types.
Support reviewed Hysteria2 (none/salamander) and TUIC v5 outer QUIC only.
Keep application listeners TCP-only, IPv6/TUN/LAN disabled in the private core,
fixed literal IPv4 server/port/interface, source expiry and guarded exact-chain
checks. Reject insecure TLS, disable-sni, TUIC 0-RTT/fast-open, hidden overrides,
port hopping, Realm/STUN and unknown fields rather than dropping them.
No browser WebRTC/QUIC or arbitrary application UDP is enabled by this support.

Wire tests use isolated loopback QUIC clients/servers with scoped fixture certs.
Their interface/provider/controller substitutions must be reported explicitly;
never claim actual physical-interface, system TUN, Wi-Fi transition, real-provider
or OAuth/chat acceptance from those fixtures. Production Guard checks stay
unchanged. Keep datagram/HTTPS/chain proof and certificate/auth/death rejection
separate from configuration-only tests.

## Desktop 0.25 scoped checks and explicit repair

Do not implement temporary/disposable browsing as a user feature; the user rejected
it. Disposable profiles are allowed only for local verification with rejecting
proxies. Health reports keep CLI, plugin and Firefox preparation separate from
route freshness, DNS-path diagnostics and real authentication. Read-only polling
never triggers DNS/STUN/Claude requests. Optional service transport diagnostics
require explicit acknowledgement, use Guard with verified TLS, send no account
credentials and distinguish 401/403/429 from network failure.

protection-monitor.cjs adds bounded file observation and offline account checks;
it is not an OS firewall, browser memory attestation or per-request account proof.
A failure latches until explicit restart/repreparation, closes managed connections
and invalidates stale async probes. Preserve normal token refresh, scoped settings,
PID birth checks and privacy seals. Do not silently repair immutable plugin code.
Explicit repair preserves a changed owned copy, requires stopped sessions, rejects
conflicts and supports interrupted moves. Stop must preserve pending UI previews.

Exit history is per environment, capped at 48h/256 events, with a private HMAC key
and masked IPs only in reports. It grants no launch permission or account risk score.
Language changes are previewed, stopped-session gated and require reprepare/deploy.
Keep en-US as the stable default. Non-English choices require a real local Firefox
trial before saving, tied to the current binary and a short expiry; refusal must
leave the original policy usable. Never turn a language-only unit test into real
Firefox acceptance. Browser launch keeps its own region gate even after a trial.
Do not modify macOS locale/timezone, daily Clash, default browser or account data.

## Desktop 0.25.1 stopped observation recovery

Live-status protectionObservation may be JSON null when Guard is stopped or unavailable. Never serialize untyped scalar values with JSONSerialization: try? does not catch NSInvalidArgumentException. Require a dictionary and isValidJSONObject first, clear invalid evidence, and retain usable Start/Stop actions. Test real JSON null, malformed observations and the real stopped-to-started UI path. This UI-only fix preserves core preview.26, privacy seals and deployment; do not reprepare identities/accounts or stop a healthy Guard merely to update the UI. Exit-history counts/read failures and optional DNS/service diagnostics are advisory and must not revoke connection permission. Fixed node/chain, route freshness, region leases and critical integrity checks remain enforced.

## Desktop 0.25.2 recoverable observation gaps

A sleep/scheduling gap is stale observation, not integrity failure. Invalidate old connections immediately and clear file-check caches, then require a full fresh local sample plus a new fixed-route probe; never reuse an in-flight pre-gap result, including shared backends. Only actual verification failures latch. Measure subsequent gaps from completion of synchronous checks so hashing/offline auth duration cannot create its own permanent loop. Emit sanitized failure categories, never raw account errors. Keep node/region/identity constraints, closed old sockets and strict native attestation. This core change requires full native reverify, immutable plugin reprepare and wrapper/service synchronization before real acceptance. Test fake-clock sleep, time reversal, slow checks, old async probes and successful recovery; actual system sleep remains separate evidence.

## Desktop 0.25.3 reuse the protected Firefox

Ordinary open/check/web/OAuth operations reuse only the positively identified current profile process. Never rewrite running user.js, account data, process ownership or region leases. Serialize launches through the existing cross-process lock. Cold launches use --new-instance with an explicit private profile; reuse uses that exact profile and only a random loopback preflight URL in command arguments, never raw OAuth URLs. Require the private per-session HttpOnly loopback proof cookie plus fresh real renderer checks and current Guard/region/process validation before releasing the destination. Reject mismatched profile/process, unsupported old sessions, timeout or command failure with no default-browser fallback. Ordinary opens never require stopping Guard or VSCode. Existing pre-upgrade browser sessions need one explicit restart.

Browser identity evidence and live route freshness are separate. A temporary expired route must not latch the browser integrity monitor; retain critical proxy/RTC/location preference validation and Guard/region admission. Test real GUI Firefox with empty profiles and a rejecting proxy; macOS headless remote delivery is unsupported by the observed fixture and cannot be claimed passed. Retain per-binary native reverify and plugin/wrapper/service synchronization for this runtime update.


## Desktop 0.25.4 panel loading completion

Chromium may ignore document.open() in a parser-inserted bootstrap script;
document.write() can leave the original pending node above a working vendor UI.
Keep the exact owned placeholder and remove it only after local protection and
document delivery succeed. Preserve a visible failure message and unavailable
vendor document on failed bootstrap. Do not bypass region/RTC/CSP checks or
remove vendor/VSCode bridge listeners as a cosmetic fix.

Real GUI regression must inspect both the sidebar and editor in empty profiles:
assert vendor root content exists and the pending placeholder is absent. A host
activation/bridge proof alone cannot verify completion of the UI. Use a temporary
loopback debugger only in that fixture, never in managed user launch arguments;
read structural booleans only, retain rejecting proxy/network canaries, and keep
real auth/traffic acceptance separate. Runtime updates require a new immutable
extension, verified wrappers and synchronized service snapshot after explicit
session shutdown. Preserve accounts, identities, node and editor workspace data.


## Desktop 0.25.5 offline account probe inside protected plugin

privacy-hook must load accounts before wrapping child-process APIs. The narrow
native auth observer captures spawnSync at module initialization and retains its
explicit clean environment, no-network/no-target-write sandbox and exact auth
status arguments. Never propagate a running host's privacy preload into that
observer; its report writes would violate the observer's read-only sandbox and
turn signed-out onboarding into CC_ACCOUNT_UNAVAILABLE. This does not exempt
normal Claude children from privacy inheritance, skip account/namespace binding,
allow unknown observations, or permit arbitrary recovery prompt arguments.

Regression must run the real supported binary under both plain and preloaded
Node, with empty per-environment credentials, and preserve account/config files.
The GUI login fixture actually clicks the subscription button and requires the
original plugin/native backend to hand the URL to the positively owned Firefox.
Use a rejecting local proxy, empty profiles and synthetic Guard/region evidence;
never print OAuth URLs or complete accounts and never count this as completed
real OAuth. Source-only backend launch without the native process helper remains
an unsupported sandbox case; verify the final package with its signed helper.


## Desktop 0.25.6 scoped captcha Canvas compatibility

Only exit-region Firefox has a local granular override for top-level claude.ai
or claude.com plus an hcaptcha.com frame. Remove the three hard Canvas extraction
blocks in that pair only, explicitly retain CanvasRandomization and disable the
efficient path there so synthetic reads demonstrate actual pixel perturbation.
Never grant a raw canvas permission, exempt the whole site, disable FPP globally,
or change proxy/DNS/RTC/geo/region controls to address a captcha warning.

Real Firefox tests use empty profiles, reserved .test HTTP origins substituted
for production scope, a loopback-only proxy and drawn synthetic pixels. Require
strict rejection reproduced, scoped near-original but perturbed pixels, unrelated
frames/top-level still rejected, and different outputs across separate profiles.
Report scheme/domain substitutions and lack of real hCaptcha/OAuth acceptance.
Keep font visibility, partitioned storage, devtools source maps and unused font
preload warnings distinct from proven authentication failures. The observed
hCaptcha rejection is a concrete compatibility conflict, not proof of the whole
intermittent network-error root cause. This privacy-policy adjustment requires
explicit user adoption before updating their running environment; preserve all
accounts/fingerprints and existing sessions until then.

## Desktop 0.25.7 target failure isolation

A failed protected upstream CONNECT refuses only that request. It does not renew
route freshness, select another node, bypass region/integrity/chain checks, or
permit direct fallback. Route snapshot, actual connection-chain verification and
protection failures still block all protected tunnels. Keep periodic exit checks
and the original expiry. Retain only the latest bounded connection-failure
stage/known-service category, never request URLs, paths, error messages, OAuth
parameters, headers, credentials or arbitrary hostnames. These observations grant
no launch permission. Regression must preserve an unrelated tunnel after a
single target failure and close it on real route/chain failure.

This bug amplifies failed resources; local reproduction does not establish the
cause of the user's first real CORS/transport failure. CORS did-not-succeed with
null status is not proof of a missing allow-origin header. Never disable CORS,
TLS verification or browser security as a workaround. Discover the actually
active environment before attributing a stopped/expired old profile to a new
profile's failure. Preserve active user sessions until explicitly authorized
shutdown; keep real OAuth and hCaptcha acceptance separate from local fixtures.

## Desktop 0.25.8 dedicated Firefox transport compatibility

Default only the dedicated Firefox to HTTPS over HTTP/1.1. Retain TLS certificate
verification, Guard, region, RTC, DNS, HTTP/3-off and account policies. Standard
mode explicitly enables HTTP/2 negotiation, still without HTTP/3. Per-environment
transport.json has strict ownership, schema and permission checks; absent means
compatible, malformed never silently means default. Preview/apply binds profile
and old bytes, expires, and serializes with browser launches. Require only this
browser to stop for a later mode change. Never rewrite running user.js or prefs.js,
stop Guard or VSCode, retarget a node, reset accounts or renew source deadlines as
a mode-switch convenience. The next cold browser launch prepares preferences;
monitor both HTTP/2 and its setting file. Report possible performance costs,
server-visible protocol differences and future compatibility limits. Never claim
all sites permanently support HTTP/1.1 or that protocol choice proves anonymity.

Keep the cold-load 9/20 and 12/20 default vs twice 20/20 HTTP1 trials separate from
real OAuth acceptance. Do not turn an H2-enabled preference into measured ALPN;
verify real HTTP1 and H2 negotiation using a private-trusted-CA local TLS fixture.


## Desktop 0.26 common protocols and explicit endpoint bootstrap

node-policy.cjs is the common policy for all private node imports. Support
standard AnyTLS (no client-metadata or auxiliary TLS wrappers), modern VMess
alterId=0 with reviewed AEAD ciphers and TLS, and TLS WebSocket for VMess,
VLESS and Trojan. Preserve the reviewed QUIC support. Reject unknown fields,
legacy VMess, skipped certificate validation, WebSocket early data and
incompatible Reality/Vision combinations; never silently drop them.

Read-only inventory and polling never resolve a node domain. Only explicit
preview with acknowledgeEndpointDNS queries the proxy SERVER domain through
verified HTTPS to literal 1.1.1.1, bounded DNS JSON with validated question and
CNAME/public IPv4 answers. No system DNS or HTTP fallback, redirects or retries
to other resolvers. This bootstrap uses the current network and may be affected
by existing TUN/VPN; it does not prove physical bypass or anonymity. It is
separate from Claude destination DNS, which remains through the fixed node.

Persist a single reviewed IPv4 in the private node, retaining TLS SNI and WS
Host; bind source/profile checks across resolution, show the pin in preview,
expire domain previews after 10 minutes, and preserve the existing source
deadline. No runtime DNS refresh, alternative address or node selection on
failure. Explicit source refresh re-resolves only after consent and existing
stopped-session gates. Validate pin/schema/address on both apply and runtime.

Wire tests run actual bundled Mihomo client and server on loopback, with
explicit physical-interface/provider/controller substitutions. Keep HTTPS,
TLS/auth refusal, chain and server-death checks separate from real providers,
TUN and OAuth acceptance. Build and package without changing the installed
App or active user environments. A runtime upgrade still needs fresh native
attestation, immutable plugin preparation, wrappers and service synchronization.


## Desktop 0.26.1 browser launch outside the Claude sandbox

The CLI child inherits the controller-denial Seatbelt sandbox. Firefox must
never be its descendant: macOS refuses nested sandbox_apply and setuid ps,
causing GPU/content failures and missing browser birth/executable evidence.
The actual incident had both missing record fields and EXC_BAD_ACCESS reports.
Do not remove Claude controller denial or disable Firefox sandboxing.

launch.cjs owns a bounded, authenticated, loopback browser broker in the
unrestricted parent before spawning Claude. Child URL openers send the target
via stdin to a helper and then the broker, never a system opener or direct
Firefox launch. The in-memory token is pinned against child env overrides,
not written to disk or logs, and disappears with parent cleanup. Broker only
accepts one validated HTTPS navigation at a time for the exact profile; it
reuses normal Guard/region/owned-browser checks and has no arbitrary command
API. Missing broker, auth, profile or readiness fails closed with no fallback.
Firefox gets a clean environment, no CLI preloads, shims or inherited auth.
A missing process birth/executable refuses navigation before committing a
browser record. Protection failure UI must not mislabel identity/integrity
failures as an exit-IP failure.

Regression must include the real controller-limited helper and actual Firefox
cold/reuse launches through the outside broker, with empty profiles, synthetic
Guard/region and rejecting loopback proxy. Final-package test also exercises
a selected system opener from supported vendor Bun --help under controller
denial; preserve no-real-OAuth/account/ISP acceptance boundaries. The privacy
seal includes browser-broker.cjs. Reverify native privacy, immutable plugin,
wrappers and service before updating a live environment; obtain explicit
shutdown authorization when dedicated work sessions are still active.


## Desktop 0.26.2 Firefox exit observation

kill(pid,0) succeeds for unreaped zombies. A positively observed ps Z state
is a stopped process, never a live browser with failed identity. The positive
macOS ps E/P_WEXIT flag is closing, not an unknown live process. Keep profile
writes blocked until actual exit, but do not latch browser integrity on kernel
teardown after userspace has stopped. Recheck
liveness if identity collection loses a concurrently exiting process; keep
unknown live processes and reused identities refused. Do not weaken proxy,
prefs, region or integrity verification to accommodate shutdown. Retain a
fixed non-sensitive browserCheckStage for diagnosis. Verify a real unreaped
zombie deterministically, ordinary unknown-PID refusal and real managed
Firefox close followed by fresh Guard samples. Native privacy reverify and
immutable plugin/wrapper/service synchronization remain required.


## Desktop 0.26.3 startup source preflight

Before waiting for Guard status or loading a private KeepAlive service, validate
the fixed saved node and source expiry with private-engine.assertSource. A node
that cannot start must produce its actionable source error rather than a generic
no-status timeout. Both desktop ready and direct service start enforce this;
never renew, download or switch nodes as a startup convenience. Diagnose the
actually selected environment, not the previous environment. Existing failed
KeepAlive loops may be explicitly stopped without modifying their node data.
Source refresh remains a separately reviewed preview/apply with account and
identity preservation and normal preparation requirements.


## Desktop 0.26.4 persistent saved nodes (supersedes source-age gates above)

User explicitly rejected periodic node re-review. Saved private node copies
remain usable indefinitely; legacy engine.expiresAt is schema/provenance only.
Never block launch, network binding or source inspection solely on node or
subscription-cache age. Reading inventory does not download; missing/changed
source does not invalidate the saved copy. Explicit updates preview differences
and preserve stopped-session, source identity/hash, node hash, engine integrity,
TLS, route, country, interface and account gates. Short-lived Guard and region
evidence remain enforced. Pending change previews expire independently after
30 minutes (domain pins 10 minutes); old previews without explicit expiry must
be regenerated. No automatic source refresh, node rotation or fallback.


## Desktop 0.26.5 explicit permanent environment deletion

Available and archived environment management both expose deletion previews.
Require exact friendly-name confirmation, fresh inventory/journal checks and
stopped positively owned sessions/Guard. Hold the shared environment mutation
lock, exclusive local-data access and deployment lock. Never stop sessions,
log out accounts, change shared system networking or delete source projects
as a convenience. Only unlink workspace symlinks themselves; refuse foreign
ownership, mount points, hardlinks and unsupported special files.

Rollback only this environment's reviewed external integration, preserving
unrelated settings and refusing conflicts. Delete its private backups and
credential-bearing deployment/workflow records; preserve shared software,
subscription sources, exported backups, system network backups and Keychain.
Publish a durable tombstone before destructive steps, deny stale load/create/
write admission, and allow interrupted deletion only through another explicit
preview. Completed tombstones retain only environment ID and completion time.
Clear per-environment GUI drafts without saving old values into the next
selection. Tests use disposable environments; never delete a real environment
while implementing this feature. Local deletion is not server account deletion
or guaranteed physical secure erasure.


## Desktop 0.27 environment-first navigation

Sidebar selection is a read-only environment view, never launch admission or
implicit service shutdown. Creation can open a standby draft while another
profile works. Keep launch continuations pinned to the viewed environment;
reject old checks after selection changes. Explicit activation checks other
sessions before invoking the unchanged core launcher, which rechecks admission.
Final setup ready/check must remain reachable while ordinary launch is gated.
Never label catalog session presence as verified protection or account login.
Catalog refresh is bounded, local and read-only; stale observations stay unknown.
Keep native menu status labeled with the viewed environment. Account tools live
under Claude/Browser, environment deletion under Data/Backups, and archived
management in the sidebar. All old detailed tools remain reachable by search.
This is a desktop-only release: preserve preview.39 core bytes and existing
runtime/attestation; do not restart protection to validate navigation.


## Desktop 0.27.1 everyday web entry

Offer the same browser-web action on the workbench and above Claude/Browser
subtabs. Diagnostic browser-check is secondary. Web opening requires its saved
connection/browser preparation and never a project folder, editor executable,
CLI login or pending plugin update. This does not exempt shared Guard integrity
or account-mismatch checks. A stopped/stale route first runs the unchanged ready
launcher after environment admission, then only a successful, uncancelled result
for the exact same environment may continue to browser-web. Never auto-retry,
open a default browser or continue after failure/selection change/cancellation.
Keep Firefox reuse, region, RTC and ownership preflight in the existing core.
This desktop-only update preserves preview.39 and runtime attestation; no real
Claude or OAuth traffic is needed for interface acceptance.


## Desktop 0.28 safe background recovery

Guard still refuses stale observations and closes old protected streams after
sleep, physical-network changes or loss of route validation. Recovery never
changes the selected node, configured physical interface, DNS policy or account,
and never replays a user request. Schedule a bounded fresh check after observed
restoration/gaps; old in-flight evidence cannot grant access. Slow synchronous
network observation counts its own duration from completion, not as a later
sleep gap. Keep country, active-region, identity, account and integrity failures
separate from transient network recovery. Store only 12 sanitized lifecycle
transitions, no destinations, credentials or raw network addresses.

UI route observation and environment inventory use independent tasks. Entering
the foreground invalidates the old presentation until a current read arrives;
it does not start services or probe an exit. Old stopped/failed states are also
unknown after observation expiry. Present waiting/rechecking/retrying distinctly
from verified readiness and actual integrity/country failure. Keep native menu
tracking non-reactive. Real lid-close, Wi-Fi/TUN transitions and authenticated
request acceptance remain separate from synthetic clocks and loopback tests.
New core snapshots require private plugin/wrapper/service synchronization before
adoption; explicitly authorize shutdown when dedicated sessions remain active.


## Desktop 0.28.1 isolate unobserved requests and coalesce executable checks

A closed or missing individual CONNECT observation refuses that request before
any user payload is forwarded. It cannot renew Guard expiry or grant an unknown
connection, and does not by itself invalidate separately verified streams.
Positive chain/inlet mismatch, route/controller/protection failure and route
expiry retain global refusal. A periodic probe's typed timeout/missing/closed
observation may keep only the original unexpired permit when its generation,
network and protection observations still match; schedule a bounded retry without
UI involvement. Never retain an initial/expired permit, renew its deadline, or
tolerate controller, TLS, country, region, positive route or integrity failures.
Record
only a fixed failure code, stage and known service category, never raw errors.

Private engine executable checks open O_NOFOLLOW and inspect descriptor metadata
and permissions on every call. Coalesce the digest only for exactly matching
dev/inode/mode/uid/gid/link-count/size/mtimeNs/ctimeNs and expected SHA256, for at
most 1000ms measured by a monotonic clock. Rehash on changes or expiry, reject
changes while hashing, preserve executable access checks, and bound the cache.
This does not authorize copying trust or suppressing integrity errors.

The user's background messaging failure was not fully reproduced by the earlier
40-second idle observation. Keep that limit explicit. Verify long background
observations with a real running browser separately from deterministic failure
fixtures; never equate a short successful check with proven sustained chat use.


## Desktop 0.29 saved accounts and scoped credential deletion

Environment switching preserves login, history, memory, editor state and browser
sessions. Catalog account labels come only from validated local binding metadata;
never run auth-status, refresh tokens or access Keychain during catalog polling.
Labels are saved hints, not current login or server acceptance. Keep single-active
admission and stopped-session checks; never copy account files to a shared slot.
Managed auth pins USER/LOGNAME to the current OS user as well as both config
namespaces. Reject project/editor overrides of these credential selectors.

This supersedes the blanket Keychain-preservation rule for permanent deletion
only: environment-credentials implements the studied, hash-identified native
2.1.304 production naming contract. Delete only the exact two services for the
owned config directory hash and exact current OS account. Never use global
Claude Code services, secret-read flags, wildcard search, shell commands, account
logout or another environment's credentials. Refuse namespace collisions, changed
metadata, unsupported binaries, unknown Keychain results and active writers.
A profile without a managed reviewed namespace explicitly retains Keychain, and
its UI must not claim all credentials were removed. No extra backup is created.
Schema-2 deletion previews expire; old previews must be regenerated. Persist
credential metadata digests in the private deleting journal before removal,
verify absence, and resume explicitly after interruption. Keep other credentials,
projects, external exports and shared software. Do not delete any real user
environment or credentials as acceptance testing.

Global residual inventory is read-only, bounded metadata. It never grants route
permission or invalidates protection. Ordinary caches/logs, account files, Desktop
state and browser profiles are separate from managed environments. Do not read
Cookie/credential database contents or clear ordinary software by default.
Native namespace evidence uses empty temporary profiles, a recording security
fixture, denied real Keychain CLI and denied network; not real multi-account or
credential deletion acceptance. New runtime needs native re-verification and
immutable plugin/wrapper/service synchronization before live adoption, with
explicit shutdown authorization for active dedicated sessions.


## Desktop 0.30 workbench and navigation review

Keep runtime/bin, package version preview.42 and native attestation bytes unchanged
for this UI-only release. Workbench row actions keep the existing project and
environment launch admission; choosing a new folder must show its actions before
first launch without inventing a last-opened timestamp. Forgetting that selection
removes it from the UI without deleting project files. Search and explicit tool
navigation must remain reachable during unfinished setup; launch gates stay in
the controller/core. Preserve visible stop actions on workbench and detail pages,
inline stop confirmation reset on environment changes, expired-state refusal,
account warnings and the native AppKit menu lifecycle. Never validate this UI by
changing active Clash, credentials, protected adapters or network settings.

## Desktop 0.30.1 first-use and sidebar navigation

An empty catalog and the default work ID do not prove legacy CAC data exists.
First-use UI offers normal setup without a legacy import choice. Retain existing
ownership directories and preferences to preserve current CC Care accounts.
Selecting the already-viewed environment from global help/archive pages must
return to its workbench before same-ID short-circuiting, without reloading its
draft or activating/stopping sessions. Busy writes still block navigation.
Keep runtime preview.42 unchanged for this desktop-only correction.

## Desktop 0.30.2 explicit browser-latch restart

A Firefox monitor failure remains latched even after the browser exits. Never
clear this latch from read-only polling or bypass protection. The desktop may
offer an explicitly confirmed restart for typed CC_PROTECTION_FIREFOX only.
Before stopping, read a fresh same-environment live snapshot with matching
service/Guard PID, then require positive stopped browser status. Unknown,
closing, malformed, stale, changed-reason or failed checks must not restart.
A successful stop continues through ordinary ready/admission and all program,
account and route checks. Never infer readiness from restart acknowledgment.
Retain preview.42 runtime and active adapters for this UI-only recovery fix.

## Desktop 0.30.3 download compatibility

This is a core preview.43 update, not UI-only. Do not use the UI-only reference
option or silently adopt it into running protection. Existing environment
updates retain native verification, immutable adapter and service preparation
and require explicit shutdown authorization for active dedicated sessions.

Desktop 0.36 supersedes the old 15-minute total and 45-second header/idle
limits: the user explicitly requested no plugin download timeout. Keep explicit
cancellation and no App-level deadline for extension-install/program-review-run.
Offline verifier/extraction deadlines and subscription limits remain separate.
At most one retry from zero on actual transport failure may use the
second exact reviewed Microsoft URL; keep the same hash/platform/version.
Never retry cancellation, certificate, hash, format or arbitrary redirect errors.
No resumable download claim. Show retries explicitly; no third-party mirror.
Subscription downloads have a 60-second total and 20-second idle limit, bounded
gzip/deflate/Brotli decoding and trimmed raw link lists/top-level node arrays.
Retain address validation, same-origin redirects, TLS and node-only import;
HTML/error pages never become node data. Fake-IP DNS refusal needs an actionable
message, not an implicit system proxy, alternate resolver or unsafe fallback.

## Desktop 0.30.4 minimal drag-install image

The DMG root exposes only CC Care.app and the Applications shortcut, with a
background arrow and fixed Finder icon/window layout. Keep manuals inside the
App Help and source archive, not as loose disk-root Markdown/script files.
Use the pinned build-only Python dependencies and verify the actual mounted
read-only image contents, shortcut target, layout and App signature. Never use
AppleScript to automate Finder or change user Finder preferences as packaging.
The sidebar shows the brand without a beta badge (removed in 0.33); the
footer keeps the plain version number.
This is UI/packaging-only: retain preview.43 and its exact signed core from the
verified 0.30.3 App reference. Do not install over a running App or adopt preview.43
into older active environments as an incidental packaging change.

## Desktop 0.30.5 persist projects on selection

Adding a project persists it immediately in the viewed environment, without
launching software or inventing lastOpened. Optional addedAt is only insertion
time and is a sorting fallback until an actual launch/handoff records opening.
Existing v1 records, pins, modes and opening dates remain readable and unchanged
when reselected. Carry the previous saved selection into its own project index.
Keep 20 unpinned entries, 20 pins, default six rows and explicit show-all. Adding
never duplicates paths or touches project contents. On add failure, retain the
old selection and do not launch the old folder by accident. Keep core preview.43
and reference signing identity unchanged; no background restart for this fix.

## Desktop 0.30.6 scoped official download certificate trust

The extension downloader alone combines bundled Node CA certificates with
macOS trusted public certificates via tls.getCACertificates('system'). Supply
this as per-request ca with rejectUnauthorized and ordinary hostname checks.
Do not set process-global CA defaults, Node TLS flags, NODE_EXTRA_CA_CERTS,
trust overrides or Keychain certificate imports. No certificate/PEM logging.
Keep exact official URLs, archive/tree/native hashes and certificate-error
no-retry policy. Missing CA API/store errors fail with actionable text.
This is for public pinned VSIX bytes, never Claude/OAuth/Guard networking.
The target Mac's actual chain is unknown; local success cannot prove its issue
fixed. A restricted tool environment failed SecItemCopyMatching and crashed
the CA query; the same bundled Node query succeeded outside that restriction.
Preserve both outcomes and run actual macOS certificate tests normally.
Preview.44 changes core identity; do not adopt into active protection as an
incidental download test. Existing managed environments need normal preparation
and deployment, with explicit session shutdown authorization when necessary.

## Subscription download certificate trust

Subscription HTTPS requests also use a bounded explicit union of bundled and
macOS trusted CA certificates, scoped to the downloader. Keep hostname checks,
TLS 1.2 minimum, rejectUnauthorized, pinned public-address lookup, same-origin
redirects and byte/time limits. Never set global TLS defaults, disable certificate
validation, fetch arbitrary issuer URLs or silently switch proxies. Emit only
allowlisted certificate error codes; never raw TLS errors or token-bearing URLs.
A current successful import does not establish why an earlier certificate check
failed. Subscription reading does not authorize node activation or source changes.

## Desktop 0.30.7 release scope

Ship core preview.45 with subscription request-scoped macOS certificate trust
and native PID-reuse recovery. Preserve incomparable/unknown identity refusal.
The OAuth response diagnostic remains unshipped experimental workspace work;
release staging restores privacy-hook.cjs and privacy.cjs from 9d6f7ae and omits
oauth-diagnostics.cjs and its candidate test. Never imply OAuth 400 is fixed.
The installed App was observed as 0.30.5; building a DMG does not install it or
update existing protected runtimes. New core adoption requires normal verification
and preparation, with explicit shutdown authorization for live user sessions.

## Desktop 0.31 explicit two-hop private route

Core preview.46 supports exactly two explicitly selected TCP nodes in private
Mihomo mode. This supersedes the earlier prohibition only for this reviewed
route; imported dialer-proxy fields, hidden chains, multi-hop and failover remain
rejected. Both nodes retain separate source hash/inode previews and optional
explicit encrypted endpoint DNS pins. Keep subscription freshness on import,
immutable saved copies, stopped-session apply and normal reprepare/deploy.
No Clash/TUN/system proxy/DNS writes or automatic adoption into active sessions.

The private node file contains one final provider node plus an owned transit
record; its hash covers both. The fixed global transit is referenced only by
that provider's generated dialer override. Physical route binding checks the
transit server. Target and DoH use the final selector; no direct fallback.
Require immutable engine config/process checks, fixed final provider route,
nonconflicting concrete transit inventory, and actual Inner TCP connection to
the fixed final IPv4/port via that transit, in addition to the ordinary app
source-port/inlet chain observation. Keep missing/mismatched evidence refusal.
AnyTLS multiplexing may reuse an existing inner connection; this evidence plus
immutable config is not a per-packet proof or a whole-machine firewall.

Do not refresh only the final node of a two-hop route: use a fresh two-source
preview. Plain existing single-node profiles and old optional UI drafts remain
readable. Closing/removing transit is an explicit saved change, not fallback.
The OAuth diagnostic candidate remains excluded by stage-stable-privacy.cjs;
never ship or claim its acceptance as part of this networking feature.
Local TLS relay + real VLESS peer tests do not establish a real airport/VPS,
Clash TUN coexistence, authenticated Claude, or DNS leak acceptance.

## Desktop 0.31.1 independent hop import and AnyTLS TLS explanation

Transit and final nodes have separate importer UI state, client inventories,
source selection, node list and read contexts. Role-tagged read-only transit
commands include the environment; never let a stale role/client/environment
result overwrite the other role. Subscription records may be shared within the
same environment, but selection and add-flow continuation are role-specific.
Do not auto-select a final node while adding a transit subscription. Preserve
old drafts and direct profiles; empty enabled transit prevents preparation.

AnyTLS is already supported. A source requesting skip-cert-verify=true remains
refused by ordinary validation. Inventory may mark canEnableTLS only after
full strict validation of an explicit verification-enabled copy. User consent
normalizes only an AnyTLS private copy to skip-cert-verify=false, preserves SNI
and original file/hash, and persists separate optional verifyTLS decisions for
each hop. Domain pinning, refresh and apply must honor the same decision.
Never turn this into a global TLS bypass, change the source, silently repair
other fields or claim that selection proves the real provider certificate valid.
Keep errors and the UI explicit about certificate refusal versus unsupported
protocol. Shadowrocket is a client; Shadowsocks is the SS protocol.

## Desktop 0.31.2 private preview continuation

UI-only fix; retain core preview.47 and exact verified 0.31.1 runtime signing
identity via CAC_UI_RUNTIME_REFERENCE. Private connection drafts always render
privateConnectionConfirmation, including the node-step change card; do not wait
for shared profilePlanID after private-engine-plan completed. Use sorted JSON
keys for optional transit preview input identity; unchanged selections must
remain identical across evaluations and changed values must invalidate previews.
Keep expiration, source drift, normal apply/preparation and stopped-session gates.
Show concrete missing-node/TLS/source/interface blockers with a return action.
Do not save, deploy or restart live protection merely to verify a visible button.

## Desktop 0.31.3 route error and SS TLS import diagnostics

Core preview.48 changes subscription diagnostics only. Never classify network
errors containing closed/close as a request to stop protected sessions. Match
explicit shutdown instructions instead. Xray SS links with security=tls are
not plain SS: retain a credential-free ss-tls inventory marker with a concrete
unsupported TLS/ECH explanation, never strip TLS to manufacture compatibility.
An imported subscription with zero selectable nodes must say the saved route
was not replaced. Changing server transport requires explicit user approval;
retain the original Reality inbound and do not weaken certificate checks.

## Desktop 0.31.4 browser program recovery entry

UI-only release, preserve preview.48 runtime bytes and attestation using the
installed 0.31.3 reference. Both CC_PROTECTION_FIREFOX and
CC_PROTECTION_BROWSER_PROGRAM must expose recovery at home, connection details
and the error bar. Program-change recovery requires explicit confirmation,
fresh typed live failure and matching service PID. Only close an owned browser
with canClose=true; positively observe its exit before restarting Guard. Keep
the ten-second observation budget and fail closed on unknown ownership,
cancellation, environment change or malformed results. Never close CLI/VSCode,
change nodes or accounts, or treat a stop acknowledgment as route readiness.

## Desktop 0.31.8 AnyTLS certificate compatibility

The user explicitly authorized automatic certificate compatibility with a
persistent notice and no extra consent dialog. This supersedes the earlier
AnyTLS strict-import-only rule. Preserve source-declared AnyTLS skip verification;
for the fixed outer AnyTLS hop, a recognized native certificate verification
error can automatically reload only that hop with a profile/node-bound record.
Keep explicit certificate pins, unknown-field checks, DNS/route/country checks,
source ownership, Claude HTTPS and other protocols unchanged. Never infer a
certificate error from timeouts, EOF, auth failure or missing route records.
Do not guess the failed hop when both hops use AnyTLS. A failed reload restores
owned files and stops the owned engine because its effective state is uncertain.
Show certificate warnings in inventory, home and connection details. Current
node, accounts, identity, and Clash are never silently replaced. New core is
preview.49; active session/adapter update gates still apply.

## Desktop 0.31.9 transport compatibility

Core preview.50 supports encrypted modern VMess TCP/WS without outer TLS,
TLS gRPC for VMess/VLESS/Trojan, and reviewed WebSocket early data (0–16384
bytes). Missing VMess alterId/cipher use modern defaults in the private copy;
nonzero legacy auth and none/zero ciphers remain refused. Preserve original
source bytes and endpoint/domain provenance. TLS gRPC cannot use Vision flow;
WS cannot use Reality or Vision. Do not strip ignored transport fields or
conflicting path/explicit early-data settings. gRPC options match bundled
Mihomo 1.19.32, not moving upstream documentation. Show gRPC labels and the
VMess no-extra-TLS notice. Existing AnyTLS-only certificate policy stays scoped.
Local wire fixtures do not establish real airport, two-hop, Claude or OAuth
acceptance. Build without modifying installed apps or running environments;
new core adoption retains normal stopped-session preparation/deploy gates.

## Desktop 0.32 schema-derived node policy (supersedes field rules above)

The user asked to validate only what affects real safety. This supersedes the
strict-field rules in 0.24 (UDP), 0.26, 0.31.1 and 0.31.9: legacy VMess,
skip-cert-verify, plaintext ciphers, port hopping, TUIC 0-RTT/disable-sni,
client-metadata and transport details are no longer refusal reasons.

runtime/node-schema.json is generated by scripts/generate-node-schema.cjs from
the vendored Mihomo source archive (hash-checked against the manifest). Never
hand-edit it; regenerate and review its diff whenever Mihomo changes. Field
names and Go types come from that schema. Fields the pinned core never reads are
dropped from the private copy with a visible notice, so a later core cannot
activate them unreviewed. Alias spellings map to the field Mihomo reads (Trojan,
AnyTLS, QUIC and HTTP use sni; VMess/VLESS use servername).

Refusals are limited to: dialer-proxy, interface-name and routing-mark; local
certificate/private-key files at any depth; ECH without a static config; TUIC ip
override; Hysteria2 Realm; XHTTP download to another server; mKCP/mekya/
tlsmirror and kcptun UDP outer layers; non-public or IPv6 server addresses;
missing credentials; reserved names; control characters; Reality or Vision
combined with incompatible transports (shown as a contradictory subscription).
Everything else that only weakens trust in the node hop is accepted with a
persistent warning from node-policy.warnings: certificate unverified, legacy
VMess/cipher, or plaintext outer layer (not reported for a final behind a
transit). Guard exit, chain, country, region and integrity checks are unchanged
and remain the actual safety net. The AnyTLS automatic certificate reload stays
AnyTLS-only; other protocols use only source-declared skip-cert-verify.

New forms: SS plugins obfs/v2ray-plugin/gost-plugin/shadow-tls/restls/jls, SSR,
smux, VLESS XHTTP/HTTP2/httpupgrade, Hysteria2 ports/hop-interval, legacy VMess
links (aid), SIP002 plugin and ssr:// links, hy2 mport. Do not port GPL Mihomo
converter code into this MIT runtime; a separately licensed Go helper using
common/convert is the intended later step. Loopback wire fixtures still do not
establish real airport, VPS, TUN, Claude or OAuth acceptance. Core preview.51,
desktop 0.32.0; adoption keeps normal stopped-session preparation/deploy gates.

SS plugin options are map[string]any until their plugin-specific schema is
walked. Run extra-DNS/local-file checks after that normalization; raw string
"true" and numeric 1 otherwise bypass an enabled-ECH check. Keep this covered
by test/node-policy-review.test.cjs.

## Desktop 0.32.1 share links through Mihomo's converter

Share-link lists in subscriptions are converted by `cccare-convert`, a separate
GPL-3.0 program in `vendor/mihomo-convert/` built from the bundled Mihomo
1.19.32 source (`common/convert.ConvertsV2Ray`). The MIT runtime only executes
it (`runtime/link-convert.cjs`): stdin JSON array, stdout JSON array, 10 s
timeout, `PATH=/usr/bin:/bin`, stderr discarded. Never translate Go converter
code into this runtime; ship the helper with its source (main.go, go.mod,
go.sum), LICENSE, NOTICE.md and manifest, like `vendor/mihomo`.

Build only with `scripts/build-convert-helper.sh` (pinned Go 1.26.8 via
`CAC_GO`, `CGO_ENABLED=0 -trimpath -buildvcs=false -ldflags "-s -w -buildid="`;
without -buildvcs=false the git revision is stamped in and every commit
changes the binary). It verifies
the Mihomo source archive against `vendor/mihomo/manifest.json` before
extracting it to the ignored `.build/` directory that `go.mod` replaces.
`--check` must reproduce `manifest.json` `sha256`. The helper silences
Mihomo's logger (it prints whole links, including passwords) and never echoes
input.

The helper's SHA256 is checked before every call. Inside the app (`core/engine`
exists) a missing or modified helper is an error: no fallback. Packaging signs
it ad hoc and records the signed digest in the app manifest (`buildSha256`
keeps the reproducible one). Only a source checkout without a build falls back
to the JS parser. The npm package carries the helper plus the Mihomo source
archive, LICENSE and NOTICE, but not the core binary or its manifest; the
helper is then pinned by hashing the archive.

`subscriptions.parse()` keeps the JS parser as the reference for the pinned
converter's gaps. Per link:
- `ss://` with `security=tls` is decided before conversion (`ss-tls`,
  unsupported); the converter would return plain SS.
- Any query parameter the converter does not read (`CONVERTER_READS`,
  extracted from the 1.19.32 source), duplicate keys, a non-root path, SS
  plugins other than obfs-local/simple-obfs with obfs/obfs-host, or unknown
  VMess JSON keys keep the JS result. This preserves "unknown options are
  never dropped silently" (ech, allowInsecure on VLESS/AnyTLS, TUIC
  allow_insecure, Trojan peer/security, hy2 mport, shadow-tls, kcptun).
- A converted node that loses a declared parameter (ech, plugin, mport,
  insecure, peer, tls/reality) or writes `network: httpupgrade` (its own core
  only reads ws + v2ray-http-upgrade) keeps the JS result, as does any
  converted node that fails node-policy while the JS node passes.
- Converter-only defaults are removed: `udp`/`xudp`, the random WebSocket
  User-Agent (it changed the list hash on every refresh), empty strings.
  `client-fingerprint: chrome` when no `fp` is given is kept: it is what Clash
  clients produce for the same link.
Converter-read lists must be regenerated with each Mihomo update.
`test/link-convert.test.cjs` compares both parsers over
`test/fixtures/share-links.cjs` through node-policy and fails on any
difference without a written expectation. Node-policy semantics are unchanged.

Tests inside a live CC Care session inherit CAC_HOME, CAC_* and a privacy
`NODE_OPTIONS` preload; some fixtures then write `sub_*` environments into the
real home. Run unit and wire tests with every CAC_* variable, NODE_OPTIONS and
the privacy shim PATH entry removed and CAC_HOME set to a fresh temp directory.
Local fixtures do not establish real airport subscription acceptance. Core
preview.52, desktop 0.32.1.

## Desktop 0.32.2 engine adoption during explicit preparation

An engine path inside /Applications changes when the App is replaced even if
the user repeats program preparation. Guard must not adopt that changed hash
on startup. Private workflows now prepare the bundled engine before privacy
verification, journal an update to a verified immutable release copy, and keep
node bytes, both hops, country, accounts and identity unchanged. Require stopped
sessions and an unloaded Guard; validate the node and incoming executable.
Startup checks engine identity before loading KeepAlive so the actual repair
instruction is shown instead of a generic missing-status timeout. Source-only
fixtures without an App engine keep their explicitly supplied executable.
Core preview.53, desktop 0.32.2; normal adapter, browser and service preparation
remains required. Never repair a hash by copying the current bytes into config.

## Desktop 0.32.3 advisory account display

The user explicitly replaced mandatory account binding with informational
account display. Account changes, missing login and observation failures must
not block CLI/VSCode or revoke Guard connections. Keep auth namespace/settings
and credential path ownership isolation. Launch admission never runs the slow
account observer. Legacy binding APIs are retained for old records only and
are not required or exposed as a UI gate.

Native offline status must use the real macOS HOME: security's Keychain lookup
returns item-not-found with a temporary HOME even when the scoped credential
exists. Both Claude namespaces still point at the environment config directory;
network and real-profile writes remain denied. Store only masked metadata and
hashes in a private per-environment last-observation cache; unavailable reads
preserve it and are labelled as previous, never current. List hints do not
invoke Claude or read credentials. The UI refreshes account information on
dashboard/open-account/foreground and shows account changes as notices. Browser
accounts are separate. Core preview.54, desktop 0.32.3; active session update
and ordinary reprepare/deployment gates still apply.

From 0.33 the foreground/open-account refresh is a detached background read
(`refreshAccountInBackground`), at most every 10 minutes per environment unless
the user opens the account page or presses 刷新账号 (foreground). It never sets
busy, never bumps statusRevision and is dropped on environment change, a running
command or a newer read; failures keep the previous display. Never put an
advisory account read in front of the protection status refresh.

Full email is returned only in desktop display responses and held in UI memory;
operation output hides displayEmail. The durable cache, catalog hints, public
account status and diagnostic sanitization remain masked. Cached full display
requires account metadata to match the last native observation's identity hash.

## Desktop 0.32.4 paired program versions

`program-catalog.cjs` is the single release-reviewed source for extension payload,
Marketplace manifest, native backend and official archive pins. Add a version
only after real-source offline telemetry/browser entry tests, native privacy
verification and actual empty-profile panel tests. This release adds macOS arm64
2.1.314, retains 2.1.304 downloads and 2.1.296 manual preparation. Do not treat the
catalog as an official-latest feed or approve arbitrary versions by a version
string. Do not include acquired vendor payloads in the App or source archive.

`program-versions.cjs` previews and journals only the paired program pointers.
Apply requires stopped dedicated sessions and an unloaded Guard, current profile
and settings hashes, retained source audits and a matching CLI binary. Use the
normal deployment journal and environment lock. Recovery uses the current
profile with only program pointers changed; never restore an old full profile,
account, Keychain, identity, browser state, workspace or route. Changed/missing
retained sources cannot be advertised as available rollback. A save is not
prepared protection or successful connectivity: always rerun the normal workflow
and reviewed deployment. Existing settings drafts must finish or be discarded
first. Native and dedicated VSCode auto-updates stay disabled; official versions
are downloaded independently, and downloading must not switch a running program.
Core preview.55, desktop 0.32.4.

Explicit rollback may end an idle failed/pending preparation only when its
program paths match the currently saved pair and its preview hash is unchanged.
Never require the failed new preparation to succeed before allowing rollback;
never end a running/unrelated workflow. Always reprepare the restored code.

## Desktop 0.32.5 connection-check TLS trust and Reality display

Guard exit probes and region/service HTTPS requests supplement their existing
Node trust with macOS trusted roots, scoped to each TLS connection through
`tls-trust.cjs`. Preserve explicitly configured Node trust; do not change global
CA defaults, install certificates, disable verification, perform AIA downloads or
retry over direct networking. Keep hostname checks and TLS 1.2 minimum. The
subscription and vendor downloader's separate stricter trust scopes are unchanged.
Classify allowlisted certificate failures by purpose and target hostname; never
log certificates, credentials or URL parameters. A failed exit-probe TLS handshake
is not proof that the VPS was blocked. A remote Mac's root/chain diagnosis remains
unconfirmed until that Mac retests; local synthetic trust tests are not target
acceptance. Show the inventory's existing Reality flag alongside VLESS/TCP;
no subscription parser or Reality parameters are changed. Core preview.56,
desktop 0.32.5. Existing working services need not be updated for another Mac's test.

## Desktop 0.32.6 one TLS trust source and explicit node trust (supersedes 0.31.8)

Root cause of the recurring certificate failures: Node verified with its own
bundled roots while Mihomo/Clash use the macOS keychain. Every HTTPS/TLS client
in runtime/ must take its trust from `tls-trust.cjs` (`download` scope: bundled +
Mac roots; `check` scope: existing Node trust + bundled + Mac roots); a test
scans runtime/*.cjs for direct clients. Never disable verification, hostname
checks or the TLS 1.2 minimum, change global CA defaults or install roots.

The exit probe is the evidence that the IP is safe, so it stays verified. Only a
probe-service failure (certificate, HTTP status, malformed trace) may try the
single fallback `1.1.1.1/cdn-cgi/trace`, through the same chain inspection. A
wrong country is evidence and never triggers a fallback. A checking-service
certificate failure is reported separately from a wrong exit. The certificate
diagnosis (`tls-diagnose`) is read-only: an unverified handshake sends no request
and only an issuer name is reported; it never records certificates or URLs.

Node-hop certificates follow the subscription like Clash: verified unless the
source declares skip-cert-verify. This supersedes the 0.31.8 automatic AnyTLS
reload and the 0.32 "AnyTLS-only" sentence. A native certificate failure on the
fixed outer hop (anytls/trojan/hysteria2/tuic, or vless/vmess/http/socks5 with
TLS; never Reality or pinned fingerprints) is only recorded. Trusting it is the
user's explicit choice, bound to profile and node, and can be withdrawn; both
regenerate and reload the running config and restore every file on failure.
Never guess the hop when both hops are eligible. Legacy automatic AnyTLS records
stay honored and are shown as trusted. Core preview.57, desktop 0.32.6.

## Desktop 0.32.7 资料与备份 / 设置与帮助 scope

资料与备份 holds only the viewed environment: local data rows (sizes and per-row
clean actions), backups (restore, export and delete per backup, import), change
records (undo, interrupted changes, deactivation, manual record ID) and the
environment itself, plus the 环境外的残留 subpage. 设置与帮助 is a global page
without environment tabs; Mac DNS/IPv6 changes and their restore records live
only there. Keep one home per function: link to it instead of duplicating it.
Data previews open in one sheet; confirming closes the sheet before the normal
confirmation alert, and the previewed plan stays bound to the environment. The
project sharing check lives in Claude 与浏览器 › 账号与登录. 排查问题 is a symptom
list linking to the owning page. Desktop 0.32.7; core stays preview.57.

## Local host integration: active environment record

Local hosts (currently Cindy) can follow the environment in use instead of
pinning one. `runtime/active-environment.cjs` owns the contract:

- `~/.cac/active-environment.json` (0600, schema 1) names the environment,
  its `bin/claude` launcher and its `configDir`. Only `guard serve` writes it,
  after it holds its `guard` environment lease and the Guard has started; the
  same process removes it on close or exit, and never removes another Guard's
  record. `cac env active` prints it with `state: active|stale|none`.
- The record is a hint, not admission. Followers must still launch through the
  named environment launcher, which keeps single-active admission and fresh
  route validation. A stale record must make the follower fail closed, never
  fall back to an unmanaged Claude.
- A host names itself with `CAC_CLIENT` (letters, digits, space, `._-`, at most
  32 characters). Leases record it for display only; switch blockers then say
  which host still holds the environment. It is never used for admission.

## Local host integration: T3 Code instances (`cac t3 status|sync`)

User decision (2026-11-24): T3 Code reaches Claude through one provider instance
per environment (`ccCare-<env>`, driver `claudeAgent`) whose `binaryPath` is the
environment's `bin/claude` and `homePath` its `configDir`. `runtime/t3-instances.cjs`
writes them into `$T3CODE_HOME/userdata/settings.json` (default `~/.t3`); T3
watches that file and reloads. Rules:

- Only `ccCare-*` instances are owned, and only their `config.binaryPath` and
  `config.homePath`. Name, `enabled` and other fields set by the user survive.
  T3's built-in `claudeAgent` instance (a bare `claude` from PATH, unprotected)
  is never created, changed or disabled by CC Care; disabling it
  (`"claudeAgent": {"driver": "claudeAgent", "enabled": false}`) is the user's choice.
- Usable = configured, not archived/deleting, profile loads, launcher file exists.
  Instances of environments that are no longer usable are disabled, never
  deleted (T3 threads keep pointing at them).
- A missing, malformed or foreign-format file, or a same-name non-Claude entry,
  is never created or overwritten. A file T3 changes during the sync is left as
  is and the command fails for retry. The previous content goes to
  `settings.json.cc-care-backup`; writes are atomic and keep the file mode.
- Locks: T3 probes `<binaryPath> --version` periodically. Through the launcher
  that is a normal `cac run`, so it briefly holds a `cli` environment lease
  (released on exit). While it lives it blocks only switching to another
  non-independent environment, like any CLI session. The
  launcher replaces any CLAUDE_CONFIG_DIR T3 passes, so homePath cannot move the
  login.
- Automatic sync: deploy apply/rollback/recovery, environment delete, archive
  and restore call `autoSync` after their lock is released. It acts only when
  T3 already has an owned `ccCare-*` instance (launcher under this CAC_HOME),
  i.e. after one manual `cac t3 sync`, and never fails the caller. Disabling
  vanished instances is limited to owned ones, so tests with a temp CAC_HOME
  cannot touch the real T3 file. A restored environment does not re-enable an
  instance; that stays the user's switch. New environments get `enabled: true`.

## Desktop 0.32.8 concurrent startup session records

VSCode starts short-lived Claude tasks before the first message. Region and
environment session scans may list a record just before its owner releases it.
Only ENOENT while opening that exact listed record or reclaiming a stale region
lease is a normal disappearance. Malformed JSON, unsafe permissions, links,
unreadable records, live unknown processes and changed region bindings still
fail closed. Never disable region checks or delay protection until a message.
Publish complete immutable lease records by renaming from outside the scanned
sessions directory; temporary names and partial JSON must never be visible to
peer scans. Same rules apply to read-only environment inspection. OAuth usage
is functional traffic, not telemetry. Core preview.58, desktop 0.32.8. Updating
the managed runtime still requires stopped dedicated windows and normal
preparation/deployment; do not modify another Mac or active sessions implicitly.

## Desktop setup journey layout

UI-only: the setup journey uses CareSubpage, a stepper with done/current/locked
states and one primary action per panel (right-aligned). Controller gates,
journeyPageIndex/journeyStage semantics and commands are unchanged;
journeyCurrentIndex only names the existing stage-to-step mapping. Locking a
later step in the stepper is presentation; never rely on it as admission.
Show running-state stop once per page (banner) and keep the deployment stop
beside the write action (0.19.2). The journey links to Mac DNS/IPv6 only via
Settings, never as a per-environment setup step. Keep runtime preview.58 and
attestation unchanged; validate with offline fixtures and an empty command sink.
See macos/设置向导改版-功能位置对照.md.

## Claude non-essential requests (per environment)

`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is Claude's own switch. Besides
optional extras it stops functional account lookups: `/usage` and subscription
limits are unavailable before the first message, and plugin catalogues stop.
Profiles may set `nonessentialTraffic: "allowed"`; absent means `blocked`, so
existing profiles keep the switch. `runtime/telemetry.cjs` `applyNonessential`
is the only place that decides it; terminal launch (`launch.cjs`, paranoid),
verified privacy injection (`privacy.cjs`) and the VSCode backend variables
(`vscode-facade.cjs`) must all use it. Allowing it removes only that variable:
`DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `OTEL_SDK_DISABLED`,
`DO_NOT_TRACK`, `DISABLE_AUTOUPDATER`, the Guard and preload telemetry
destination blocks and verified privacy stay unchanged. Allowed requests leave
through the same managed route; Guard has no destination allowlist, so this is
a privacy-policy choice made by the user, never a deployment default.
`accounts.cjs` keeps the switch because its probe runs with networking denied.
Change it with `cac privacy requests allow|block --env NAME` (or the Claude page
row): it writes the profile through the normal journal, requires stopped
dedicated windows and an unloaded Guard. It changes the profile fingerprint,
so reprepare the dedicated plugin/browser and redeploy before restarting Guard.
The desktop treats this as a write, refreshes the saved status and opens the
normal preparation path; it must not leave a stale “blocked” row or suggest that
restarting Guard alone updates the sealed extension policy. Drop inherited
non-essential-switch entries from the VSCode settings array as well.
Because `telemetry.cjs`, `launch.cjs` and `privacy.cjs` are attested pieces,
updating the runtime makes existing privacy verification stale; re-verify the
exact Claude binary during normal preparation.

Core preview.59, desktop 0.32.10 include this backend change together with the
0.32.9 setup UI. The preview.58 UI-only preservation note above applies to that
earlier UI merge only; do not reuse the old runtime for this release.

## Desktop 0.32.11 preparation recovery

Existing environments read the local environment/session inventory before
workflow-start, workflow-resume or workflow-repair-apply. A loaded Guard or
dedicated session blocks the UI continuation with inline stop/retry actions;
unknown inventory is not permission to continue. This read-only preflight is
guidance, not admission; keep backend write checks. The continuation is bound
to the viewed environment and the exact command, consumed once, and discarded
on cancel or environment change. Never automatically stop a Guard or close
user windows. A missing/cleared live status must not hide the preparation page's
Stop control. Workflow failures stay visible at the top even after status
refresh/stop; preserve completed steps and resume the same workflow explicitly.
Core stays preview.59: this is a desktop-only change, so validated UI runtime
preservation against the 0.32.10 distribution is supported.

## Desktop 0.33 proprietary license and purchase codes

CC Care's own code is proprietary from this release (LICENSE, rights-holder name
still to be filled in by the owner). Earlier MIT releases stay MIT. Keep the
upstream nmhjklnm/cac MIT notice in THIRD_PARTY_NOTICES.md and keep GPL-3.0
Mihomo/cccare-convert as separate executables with their LICENSE and corresponding
source inside the App; never copy GPL code into CC Care's own code. Node and its
libraries keep ThirdPartyNotices/. verify-mac-bundle checks these files.
`core/package.json` and `npm-shrinkwrap.json` still say MIT only because the
UI-only runtime preservation requires them byte-identical; change their license
field (`SEE LICENSE IN LICENSE`, `private: true`) with the next core release.

Licensing is buy-once per major version. `macos/License.swift` verifies offline
Ed25519 purchase codes (`CCC1-…`, format in docs/授权与兑换码.md) with the embedded
`LicenseConfig.purchasePublicKey`; the 0.x preview counts as major 1. The private
key and issued codes live outside the repository (`~/.cccare-license`, written by
`scripts/license-tool.cjs`, which refuses repository paths). Never commit keys,
code batches or the ledger, and never replace the public key without a new major
plan: every sold code depends on it.

The license is desktop-only. Runtime, Guard, attested privacy pieces and the
`cac`/`bin/claude` launchers never read it, and it must never weaken, stop or
alter protection. Without a license only the four Claude-opening commands are
refused (`LicenseGate.launchCommands`: terminal-open, open-workspace,
browser-web, account-login-terminal), at the top of `Controller.run` before any
check or process starts; setup, checks, Guard start/stop and data tools stay
available. No trial. Command-sink fixtures default to an unenforced license and
never read the real file; `scripts/verify-license.swift` tests the gate with an
injected store and Node-issued codes. The install ID is random, never a hardware
identifier.

Online activation is reserved, not enabled: `activationEndpoint` and the separate
activation key are nil. Its contract (activate/refresh/deactivate, device leases
with a 14-day grace) is in docs/授权与兑换码.md.

Editions are a compile-time switch, not branches: keep one main branch.
`scripts/build-mac-app.sh --edition personal` (or CCCARE_EDITION=personal) adds
`-D CCCARE_PERSONAL`; `AppEdition.personal` then makes `Licensing.standard`
unenforced and hides the license page/search entry. Default is commercial.
Info.plist `CCCareEdition` records the edition for verify-mac-bundle and the DMG
name (`CC-Care-<v>-personal-macOS-arm64.dmg`); enforcement never reads the plist.
The owner builds personal for their own Macs; never upload or sell a personal
build. verify-license.swift runs in both editions. Activation requests must not go
through the protected Claude route or carry account, environment, node or spoofed
device data. Desktop 0.33.0; core stays preview.59 (UI-only build with the
0.32.11 reference is supported).

## Desktop 0.33.2 PPPoE dial-up exit interface

The private engine's outer interface is Wi-Fi/Ethernet (`enN`) or a PPPoE link
dialled over Ethernet (`pppN`); nothing else. TUN/utun, bridges, IPsec, awdl
and other virtual interfaces stay refused; do not widen this list for other
access methods. PPP is point-to-point, so its scoped route may report no
gateway; `enN` still requires one and the route interface must always match.
Interfaces whose only IPv4 is self-assigned 169.254 are neither offered nor
bound (the Ethernet port under PPPoE). networkBinding keeps checking the outer
hop from private-route.outer, so two-hop routes bind the transit server.
Redial or address changes go through the existing stale-observation recovery;
no automatic interface switch. Based on PR #1 (TinyPandar), reimplemented on
0.33.1. Local fixtures only: real PPPoE acceptance must come from a dial-up
Mac. Core preview.60, desktop 0.33.2; adoption keeps normal stopped-session
preparation/deploy gates.

## Desktop 0.33.3 reused PID and uncertain sessions

An old Firefox record can point at a new protected system PID: kill(pid, 0)
returns EPERM and proc_pidinfo may refuse it. The signed native helper may read
the same precise kernel start instant via read-only KERN_PROC_PID. Preserve
microsecond identity validation, exact PID/size checks and failure refusal;
never fall back to ps, process-name guesses, age-based cleanup or relaxed
admission. Check comparable recorded birth before signal permissions in the
environment and browser paths. Positively reused records are ignored read-only;
unknown or malformed identities still block and display 待核实 rather than
使用中. Keep actual live sessions blocking. Core preview.61 changes attested
code/helper: normal stopped-session reverify/reprepare/deploy is required;
never patch an active release or copy old privacy records. See
macos/环境状态误判与进程复用-0.33.3.md.

browser.status reads the native start instant directly before its ps-based
evidence, so a failing /bin/ps cannot hide a proven reuse. Read-only inspection
still never deletes records; `acquire` (under the environment mutation lock)
calls `reapBrowserRecords`, which removes only login-browser/process.json files
with a native start instant proven reused or dead, skipping environments with
a launch.lock, a deletion journal, a non-native birth or bytes that change
while checked. Never extend reaping to guard/private-engine/VSCode records:
those carry recovery meaning.

## Desktop 0.34 strict container mode (experimental, opt-in)

`runtime/strict-container.cjs` runs the Linux Claude CLI in a container whose
only exit is this environment's Guard (design: docs/严格模式设计.md; spike data
on branch spike/strict-container). The workload joins only `cccare-<id>-internal`
(`--internal`, no gateway), runs as 1000:1000 with `--cap-drop ALL` and
no-new-privileges, and mounts exactly the project and its own data volume. A
separate read-only egress container forwards with socat to
`host.docker.internal:<guardPort>` only. Protection never depends on a process
inside the workload; Guard failure leaves it without any network. Arguments are
generated and checked (assertWorkload/assertEgress) before execution: never add
privileged, cap-add, host/bridge networking, docker.sock or extra mounts, and no
credentials or proxy variables enter the container besides EXIT_PROXY.

Users install OrbStack (supported) or Docker Desktop (unverified) themselves.
`strict-status` is read-only and never starts the runtime; the pinned image is
built only by explicit `strict-prepare` from runtime/strict/Dockerfile, which
pins the official linux-arm64 Claude binary by manifest SHA256. Docker CLI calls
pin `--context` and a fixed PATH (CLI directory for credential helpers); an
inherited DOCKER_HOST cannot redirect them. Strict terminals reuse the one-use
terminal request (purpose "strict", same Guard/region freshness and license
gate) with validateStrict instead of the Mac binary attestation; the launcher
holds environment and region leases and durable Docker container identities;
release the host leases after confirmed removal, or preserve an unknown/busy
Docker blocker if removal cannot be confirmed. Stop an idle egress afterwards. Guard rules apply unchanged: only HTTPS 443
domains work inside. Claude reports Linux there. `strict-cleanup` removes one
environment's containers, network and volume; environment deletion includes
these objects in its reviewed, resumable plan. Removal errors must propagate. The desktop switch (`strictModeEnabled`) only shows the entry.
Fixture tests never count as real OAuth or chat acceptance. Core preview.62,
desktop 0.34.0.

## Desktop 0.34.1 strict mode recovery

Core preview.63: explicit image preparation is an asynchronous long operation
(up to one hour), with bounded progress events and cancellation of its process
group. Never use the ordinary 120-second UI timeout. Pin the generated image
ID to its recipe receipt; a tag or Docker label alone is not attestation. Check
project auth settings in prepare, one-use execution and immediately before the
strict mount; no shared project API key or credential-directory override.

Publish the selected Docker context before external resource creation, and
container name before create, then persist its actual ID. Workload uses create
then attach; Docker client exit must remove and verify the real container. A
launcher SIGKILL leaves durable blockers. Stop only owned objects; mismatched
identities or unavailable used runtimes remain unknown. Explicit strict-stop
preserves login volumes; strict-cleanup and reviewed environment deletion remove
them, propagate errors and allow re-preview after partial cleanup. No broad
Docker prune. Cleanup must not mutate the environment file inventory during
permanent deletion. Reused egress must match the verified image, command, user,
capability and mount contract; repair a missing internal attachment, reject
extra networks. Generated locales support the region languages; timezone data
handles daylight saving. OrbStack local fixtures are not OAuth/account proof.

An environment that already used strict mode stays bound to its recorded
container runtime; global runtime discovery may fall back only for a new
environment. Never turn an unavailable original volume into a silent fresh login
under another Docker context.

Do not require Docker for native-only environments. Strict state or a retained
legacy strict-terminal request is the usage evidence for runtime checks; merely
having Docker installed does not make every environment container-backed. Old
strict request evidence with an unavailable runtime remains unknown.

## Online activation service (server/license-worker)

Cloudflare Worker + D1 implementing the activation contract in docs/授权与兑换码.md.
It stores only SHA-256 of CCARE short codes, random install IDs, days and App
versions; never IPs or Claude/environment data. Leases are signed with the separate
`activation` key (PKCS8 PEM in the Worker secret `ACTIVATION_KEY`, never in the repo);
the device limit is one atomic INSERT…SELECT. `license-tool.cjs issue-online`
keeps plaintext codes only in the private local batch file. The desktop stays the
only enforcement point: runtime, Guard and attested privacy never read licenses.
The deployment branch prepares an explicit free workers.dev endpoint and public
activation key. A build or test must never create Cloudflare resources or upload
private keys; cloud publishing remains an explicit owner-authorized operation. Tests use SQLite as a D1 stand-in and prove nothing about Cloudflare,
mainland-China reachability of workers.dev, or a real purchase flow. Offline CCC1
codes already sold stay valid; the cutoff only refuses ones issued after it.

## Desktop 0.34.2 workbench strict container switch

UI-only (core stays preview.63). The feature is named 严格容器模式; the switch
(`strictModeEnabled`, a global UI preference) lives above the workbench project
list with a click popover explaining scope and limits. While on, a readiness bar
shows unknown / runtime unavailable / image missing / running / ready with one
fix each. Its status read uses `readInBackground` (no busy, no statusRevision
bump, results dropped on environment change, 30-second reuse) and never starts
the container runtime. Row buttons ("严格容器") are disabled until the last
status says available and image ready; the core still rechecks every launch.

## Desktop 0.34.3 online activation deployment

UI/service-only, Guard core remains preview.63. Preserve the reviewed 0.34.2
runtime bytes when packaging. Use only the existing free account and workers.dev
endpoint; never enable paid plans or purchase a domain as deployment plumbing.
Production activation key upload needs explicit owner authorization. Keep private
keys, issued plaintext codes, leases, local Wrangler state and dev-vars outside
Git and all artifacts; source packaging excludes .wrangler/.dev.vars/.env.

Activation uses one conditional UPSERT so concurrent identical installs remain
idempotent even at the device limit. Read request bodies with a byte limit before
allocation. Worker code does not store IPs or Claude data; this does not promise
Cloudflare itself sees no connection metadata. Disable Worker observability and
preview URLs by default. A signed 30-day lease plus 14-day grace is deliberately
not instant revocation: freeing slots, revoking and removing local license are
separate operations. Never use license failure to stop Guard or existing sessions.

Live deployment tests use only temporary license rows and random install IDs,
verify signatures with the production activation public key, exercise the real
Swift URLSession client against a private temporary license store, and delete
only known fixture IDs afterwards. No real Claude or account data enters these
tests. Report local tests, cloud tests, packaging and target-Mac activation
separately. Keep existing offline purchase key and already issued codes valid;
new sales use online short codes after the explicit issuance cutoff.

When online activation is configured, the license page must describe online
activation/renewal and show CCARE input and lease expiry; never keep an
all-offline/no-upload claim. Device removal may need administrator slot reset
if the deactivation request cannot reach the service.

## Desktop 0.34.4 subscription client identity

Providers pick node formats by User-Agent: a plain "Clash" client received
`proxies: []` for an AnyTLS-only list while Meta/Mihomo clients received the
nodes. Subscription downloads send `Clash.Meta/CCCare mihomo/1.19.32` (the
bundled core is Mihomo); keep the name matching the pinned core and never spoof
another application. An empty `proxies` list gets its own message, not the
1-512 range error. Everything else is unchanged: node-only import, address and
TLS checks, same-origin redirects, limits. Real-provider acceptance came from one
user's list only (45 AnyTLS nodes); it does not establish other providers.
Core preview.64, desktop 0.34.4; normal stopped-session preparation/deploy gates.

The subscription fix is integrated into main as desktop 0.34.4 / preview.64
to distinguish it from the online-activation 0.34.3 / preview.63 build. This
release changes runtime/subscriptions.cjs: do not preserve the 0.34.2 or 0.34.3
core with the UI-only packaging option. Build the new runtime normally; retain
normal session shutdown and environment preparation gates before deployment.

## Desktop 0.35 environment exposure checks

Core preview.65. Exposure checks look at what the environment itself sees (strict
container, dedicated Firefox, exit); never add host-wide UDP/DNS/WebRTC probes
(design: docs/环境暴露面检查设计.md). They are advisory and never gate a launch.

`strict-container.selfTest` runs the fixed `SELFTEST_SCRIPT` through bash in a
throwaway workload with the real session's hardening and internal network, no
project or data mount and no image change (the slim image has no curl/dig/ip).
`assertWorkload(..., {selftest:true})` accepts exactly that command; keep it free
of `${`, docker socket paths and anything needing extra packages. Only fixed
CHECK names are parsed; a run without every check plus SELFTEST_DONE, a timeout
or an unconfirmed cleanup is never a pass. The result file is bound to the image
ID and runtime and is ignored for any other. Only the Guard-reachable check sends
anything (a CONNECT to a literal IP that Guard refuses before dialing).

`exit-profile.cjs` is explicit-only: `acknowledge` is required, Guard must already
be ready and unchanged across the lookup, otherwise nothing is sent. It asks
ipinfo.io and PeeringDB through the environment's Guard (verified TLS via
tls-trust), keeps only ASN, name and category (never the exit IP) and compares the
address the service saw with Guard's. ISP is a category: `residentialVerified`
stays false and the UI says so.

Browser check schema 3 adds `fontsVisible`, restricted to the fixed FONT_PROBES
list (width comparison on a canvas); older pages report null/unknown. The 48-hour
exit-change banner reuses the existing masked history and is not a risk score.
Fixture tests do not establish real Firefox font behavior, real ipinfo/PeeringDB
responses or other Docker runtimes. Desktop 0.35.0.

## Desktop 0.35.1 interface polish

UI-only; core stays preview.65 (UI-only packaging with a 0.35.0 reference is
supported). While a command runs, only editors and forms lock (`lockedWhileBusy`:
setup journey, connection editors, plugin and browser pages, Mac network and
daily-Clash tools). Overviews stay readable and navigable, so every action on them
must still be disabled while busy; Controller.run and request ignore anything
started while busy. Never let a form change a draft while a command bound to it
runs. "全部检查" runs only guard check, region-check and browser-check, while the
background is running, stopping at the first failure; lookups that reach third
parties (exit network, Claude service, DNS, certificate) keep their own
confirmation. The status menu adds a web entry and three fixed recent-project
slots: items are created once at install, refresh changes only titles, visibility
and enablement, and launches use the normal openProject/openClaudeWeb gates. The
commercial edition hides the daily-Clash group from the settings overview; it stays
reachable through ⌘K. All stop actions are named 停止保护….

## Desktop 0.34.5 Claude Code 2.1.321 (Fable 5.2)

Core preview.65 adds 2.1.321 as the recommended reviewed program (older pins
kept). Its static review against 2.1.314 is in
evidence/claude-code-2.1.321-static-review.json. Four new inherited selectors
are stripped: HOST_OWNED_CONFIG_DIR, BRIDGE_SETTINGS_BINDING,
I_ACCEPT_CROSS_ORG_DATA_RISK and the USER_DELEGATED_SESSION_ prefix. The strict
image pins the official 2.1.321 linux-arm64 checksum. The dynamic review
(`scripts/review-claude-version.sh`, ordinary Terminal only) and the unit suite
were not run outside the sandbox for this build, at the owner's request;
native privacy verification still runs during each environment's normal
preparation and refuses on failure. Do not describe this build as having
passed the GUI panel, roundtrip or full regression checks until they run.
The in-app review design is docs/Claude-Code版本自动审核设计.md.

The build can reuse an already bundled Node (`CAC_NODE_BINARY` pointing at an
installed App's node keeps its ThirdPartyNotices; since 0.36.28 only an App that
carries `ThirdPartyNotices/node-LICENSE`) and Command Line Tools with
`CAC_SWIFT_PLUGIN_PATH` set to Xcode's macro plugin directory.

## Resumed-session file-history hard links

Claude Code 2.1.314/2.1.321 FileHistory migrates backups into a resumed session
with fs.link (copy only when linking fails), so `.claude/file-history` normally
holds files with several names. The launch state audit (auth-policy) accepts a
multi-name regular file only when every name (nlink, rechecked after the walk)
was found inside this environment's walked state directories; any name outside
them, in an unwalked directory, or on history.jsonl/stats-cache.json still
refuses. Never break or copy the vendor's links as a repair. local-data-fs.tree
(backup, export, migration, cleaning) and permanent-deletion inventory apply
the same proof within the traversed tree, rechecking nlink afterwards; a
subtree holding only one name, or any name outside, refuses. Ordinary
single-file reads (safe/hashFile without linkedLeaf) stay single-name. Backups
restore linked names as identical independent files.

## Desktop 0.35.2 in-app Claude Code release review (core preview.66)

This supersedes "add a version only by a CC Care release" in 0.32.4 for
versions newer than the built-in recommendation. `runtime/program-review.cjs`
reviews an official release on the user's Mac: official manifest checksum,
Anthropic Team ID Q6L2SF6YDW codesign, the built-in baseline comparison
(manifest/settings keys, VSCode API surface vs SAFE_NEW_APIS, webview tokens,
normalized Keychain naming module, settings files/sources, call-shaped process
tokens), auto-stripping risky new CLAUDE_/ANTHROPIC_ variables, then the packaged
offline verifiers (core/scripts) including the real empty-profile VSCode panel.
Any comparison that needs judgement or any failing verifier refuses and keeps the
current version. Never widen SAFE_NEW_APIS, RISKY or PROCESS_TOKENS loosely, or
turn a refusal into a warning; add a built-in review instead.

Records live in ~/.cac/software/claude-code/reviews/<v>.json (0600, owner, single
link). program-catalog loads only `approved` records bound to the exact core
version, with every check passed, that do not collide with built-in versions; a
record can add a version and strip names but never change a built-in pin. A
`candidate` record is visible only to verifier processes that name its absolute
path in CAC_PROGRAM_REVIEW_CANDIDATE and is never recommended. An App update
invalidates local approvals until the user reviews again. Approval installs the
already verified archive through the ordinary pinned installer in a fresh
process. Review never switches a running environment: adoption still uses the
program-version preview, stopped sessions and normal preparation/deployment.
The strict container image stays on its built-in pinned version. The release
check reads `<bucket>/latest` only; no account, environment or node data is sent.

## Desktop 0.36 storage management (core preview.67)

`runtime/storage.cjs` discovers existing old program stores and per-environment
backups without a migration or scan writes. Preserve current and archived
environment references, launchers, service plists, running App runtime leases bound to native process birth,
retained plugin dependencies, deployment/workflow/version rollback records and
the built-in review baseline. Unknown ownership, unreadable records or unknown
running App ownership block program cleanup. Never silently forget rollback
history to make files deletable. Program cleanup needs an explicit bounded,
15-minute preview and fresh metadata/reference checks under the environment
mutation lock. Downloads/reviews publish storage readers; preparation and
deployment serialize publication. Detach reviewed program directories into
private storage-trash with a receipt before removal, so interrupted cleanup
stays visible and retryable. Backups require individual opt-in and existing
local-data purge transactions, stopped-session gates and recovery; preflight
all selected backups before any removal. No automatic startup cleanup or
account, browser, identity, network, installed App or live Guard changes.

Only recent history keeps old programs alive (since 0.36.28: per environment the
newest applied deployment for each managed file, superseding `RETAIN_RECORDS`=3),
every unfinished record, rolled-back and
recovered records excluded, and the newest finished workflow per environment count
as references. Older journals stay on disk and stay undoable as configuration
text (remove-integration still walks the full chain), but their program paths no
longer block cleanup; undoing that far back needs a fresh preparation. Never
extend this to unfinished records, and never delete journals themselves.

## Desktop 0.37 explicit stable slimming (core preview.68)

The user explicitly requested a native stable-slimming option that keeps all
current environments runnable and removes expendable old backups. Stable mode
is explicit and preview-bound; normal retention stays separate. Retire only
finished/expired history, bind exact record hashes, keep unfinished references,
current profiles/launchers/services/processes/App leases and plugin dependencies.
Retain small audit records and deployment evidence with storageRetired=true;
refuse retired direct rollback/version adoption. Full integration removal may
traverse retired history only after validating its final virtual result against
removed-program receipts before stopping services or writing anything.
Recognise legacy incident bundles using bounded directory/content evidence;
never execute repair scripts. Keep small network undo records. Backup purge
uses existing transactions; browser caches are opt-in (default off), known
cache roots only, owned Firefox, held data-access leases and stopped-browser
checks. No automatic close/stop/account/network changes. Measure blocked files
separately from deletion eligibility. Permit contained relative symlinks without
following them for deletion and legacy group-write bits only beneath a private
selected root; external links and foreign ownership still refuse.

## Desktop 0.36.1 cleanup selection correction (supersedes the 0.37 label)

The user requests patch-number increments for small CC Care changes and two
checkbox shortcuts instead of a cleanup-mode picker. Ship this follow-up as
0.36.1 / core preview.69. Keep one overview list with ordinaryDeletable and
requiresRetirement; reading it never selects files or retires history. The
ordinary checkbox selects only ordinary expendable items; the additional
checkbox adds old rollback/backups without taking over existing selection.
Browser caches remain manual. Individual retirement-dependent rows require the
matching acknowledgement; deselecting it clears dependent rows. Preserve the
same backend preview/apply gates and explicit retirement consequences. No
selection change may mutate data, run a new scan or auto-start cleanup.

## Desktop 0.36.3 one navigation model (UI-only)

Core stays preview.70. Sections keep their tab keys (connectionTab, claudeTab,
recoveryTab, settingsTab); `CarePlace.title` is the single name of every
subpage and `MainView.subpage(...)` draws all of them. Tabs, the sidebar and
search (`navigate`, `visit`) always land on an overview and clear the origin;
cross-page links use `jump(...)`, which records `Controller.navOrigin` so the
destination's back row (or the return row above an overview) goes back to where
the link was pressed. An origin is honoured only while page and tab still match
its destination; never treat it as admission or state.

程序与存储 is a whole-Mac page under 设置与帮助 › 这台 Mac (supersedes its 0.36
placement under 资料与备份); 修改记录与撤销 is a 资料与备份 subpage; Claude Code
版本 is separate from 插件与设备信息保护. Affordances: a row with a chevron
opens a subpage; a trailing button acts in place; a trailing "…" only means a
confirmation or file picker follows. A preview sheet (`CareSheet`) is the
confirmation: data and storage previews run the previewed plan from their final
button and must show `confirmationText` inside the sheet. Commands, gates and
disabled conditions are unchanged; keep every function reachable through ⌘K.
Validate with offline fixtures and an empty command sink only.
See macos/导航与页面改版-功能位置对照.md.

## Desktop 0.36.7 online-only licensing (core preview.73)

The user retired offline purchase codes (supersedes the 0.33 CCC1 text and the
0.34.3 cutoff). The App no longer embeds the purchase public key, `LicenseToken`
only parses device leases (payload kind 2, signed by the activation key), and a
kind-1 CCC1 token is recognised solely to show `offlineRetired`; it is never
verified, even if its signing key were trusted. `license-tool.cjs` has no
`issue` command and refuses a purchase key; sales use `issue-online` CCARE short
codes (SQL imported into D1 before the txt goes to the card platform). Leases,
30-day validity, 14-day grace, the personal edition's unenforced license and the
runtime's independence from licensing are unchanged. Old purchase private keys
in ~/.cccare-license are no longer used; never recreate the offline path.
Verify with scripts/verify-license.swift (both editions) and test/license-*.test.cjs.


## Desktop 0.36.8 one confirmed setup run (UI-only)

Core stays preview.73. The owner explicitly asked for fewer steps after an App
update and in first setup. This supersedes, for the private backend only, the
0.19.3 "never auto-stop/redeploy" and 0.32.11 "never automatically stop a Guard"
sentences when the user has confirmed the whole run once: `Controller.setupRun`
(`runSetupThrough`, `startBackgroundUpdate`, `continueSetupRun`) then issues
guard stop, the normal workflow, deployment-apply of the freshly generated plan
and `desktop ready` in order. The confirmation text must list those steps and
say that open dedicated windows stop the run and are never closed for the user.
Every command keeps its backend checks and the UI preflight; the run ends on any
failure, refusal, cancellation, environment change, draft or interrupted write,
and a stale run must never apply a deployment plan (setup() reports whether it
started). Nothing runs before the confirmation and no read-only refresh may
start a run. External Clash mode keeps step-by-step confirmation because it needs
a manual reload. Step-by-step entries (deployment preview, stop beside the write
action) stay reachable.

Wording: 后台保护, 启动保护 / 重新检查连接, 准备专用程序, 写入后台设置, 检查连接,
专用窗口, 出口节点; the close-windows note is `DesktopText.closeWindowsFirst`. Never
reword strings that are matched against backend output. Fixture checks with an
empty command sink do not establish a real update-and-restart on a Mac.
See macos/设置与更新流程简化-对照.md.

## Desktop 0.36.9 setup progress from evidence (core preview.74)

`changeFlowPhase` is the only remembered progress and only means that a change
is in flight; `needsClashReload`, `journeyIsFirst`, `settingsUnsettled` and
`protectionCanStart` are derived. Do not add another stored flag or remembered
page. setupEvidence (desktop-journey.cjs, read-only, additive) says how far the
change got:

- `deploymentPending` (private backend only): a fresh `deploy.plan` would still
  change the launchers or the service file. null means unknown, never current.
- `preparationRuntimeCurrent`: the newest completed workflow was run by this
  runtime. While false, prepare never advances to deploy: the old preparation
  seals the old launcher.
- `routeConfirmed`: `desktop ready` succeeded for exactly the installed files
  and the newest completed preparation. `journey.json` (0600, per environment)
  holds only hashes and a workflow ID. It is a progress note: it grants no
  launch permission, is never renewed by polling and never replaces Guard
  freshness.

Evidence only moves a change that is in flight (check to deploy when a write is
due; check to complete when confirmed). It must never push a settled
environment back into setup: an App update alone leaves working environments
usable (0.19.3), and profile writes such as certificate trust change the
fingerprint without needing a new preparation. The external-Clash reload step
stays remembered because the App cannot observe it. Core changed, so existing
environments go through the normal update, preparation and deployment.
