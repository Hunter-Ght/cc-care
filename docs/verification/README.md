# CC Care 0.15.1 — explicit client reload and owned-hook scope (2026-10-25)

## Managed telemetry and device keys — Firefox verification (2026-12-24)

- Verified on macOS with native headless Firefox, an account-free disposable
  profile, and the dedicated Firefox preferences. A local test Guard in its
  ready state received the browser's test HTTPS CONNECT. Its fixture upstream
  intentionally failed. After the test Guard stopped, the browser's HTTPS
  request failed as expected.
- Unverified: successful HTTPS through a live exit, direct TCP beyond the
  controlled browser request, system DNS, IPv6, and UDP. The test process
  could not open BPF for packet capture. Firefox preferences were unchanged.

## Desktop 0.37.9 / core preview.101 — transit recovery forward port (2026-12-23)

- Ported from `fix/transit-recovery-pending` (968bb5d, based on 0.36.31) onto
  0.37.8, re-applied to the transit-pool path. Verified: transit-refresh and
  transit-pool suites pass, including a stale single-transit preview during DNS,
  an unreachable literal IPv4 entry, and pool previews refusing tampered
  settings, schema-1 previews and post-preview profile edits. Both Commercial
  and Personal Swift typechecks pass; `verify-ux-enhancements` (its stale
  `windowsOpen` call fixed; that file already failed to build on main),
  `verify-strict-ui`, `verify-environment-ui` and `verify-node-import-ui` pass.
- `npm run check` passes; `npm test` 1041 pass, 9 skipped (not passes), 1 fail —
  the known nested-sandbox Seatbelt `EPERM` case.
- Unverified: real Guard/transit refresh on a live two-hop environment and a
  real App GUI click-through.

## Desktop 0.37.8 / core preview.100 — VZ read-only folder staging (2026-12-23)

- Verified: `npm run check` passes; `npm test` 1039 pass, 9 skipped (not passes),
  1 fail — the known nested-sandbox Seatbelt `EPERM` case in
  `test/fingerprint-hardening.test.cjs`. New loopback tests cover 40 per-task
  read-only folders using one slot, cap fallback, symlinks kept verbatim, eager
  idle-slot reclaim and removal of exited leftovers older than 2 minutes.
- Verified on the real prepared VM (live state, 15/16 slots held by 3 running
  tasks): a throwaway `--network none` container with 3 read-only skill-like
  folders allocated 0 slots, read the copies, ran an executable, resolved a
  cross-folder symlink inside the container, was refused writes, and its staged
  copies were removed with the container.
- Unverified: real Cindy GUI with many parallel tasks after installing 0.37.8;
  no App was built or installed for this change.

## Desktop 0.36.6 / core preview.73 — private backend authorization (2026-11-12)

See [个人版后台授权验证](个人版后台授权-0.36.6.md): personal component 1.1.0
adds authenticated private control/proxy inlets and per-start credentials. Final
related tests pass 26/26, including real sandbox refusal and preparation/rollback.
Serial wire suite passes 35/36 with one AnyTLS timeout; that case passes alone
within the unchanged deadline. Final authorization refusal/rotation and reproducible
build checks pass. Personal App/DMG signatures, 485 resource hashes, DMG layout
and isolated internal package smoke pass. Initial full-suite failures and serial
reruns are retained separately. No local exposure-check feature, installation,
scanner acceptance or strict process allowlist.

## Desktop 0.36.5 / core preview.72 — personal network component (2026-11-12)

See [个人版网络组件验证](个人版网络组件-0.36.5.md): reproducible personal core,
12 related checks and 35 isolated wire tests passed; App/DMG and both license
editions verified. Full unit suite has 28 stopped-session failures reproduced
unchanged on main and 2 skips. Nothing installed, no scanner or target acceptance.

## Desktop 0.36.1 — unified cleanup checklist (2026-11-11)

- Replaces the locally built 0.37.0 label with the user-requested patch number;
  internal core advances to preview.69 to bind the new read-only overview API.
- One overview returns ordinary eligibility and additional retirement-dependent
  eligibility in the same list. It performs no retirement, plan writes or
  default selection; existing plan/apply authority remains unchanged.
- Two checkboxes select ordinary items and additional old rollback/backups.
  Clearing either removes only its corresponding selection; cache stays manual.
  Individual old-program selection adds its required retirement acknowledgement;
  deselecting that acknowledgement removes dependent old-program selections.
- Storage suite: 30 passed, no failed/skipped. Swift production source fixture
  passes initial empty selection, both groups, additive/removal behavior,
  manual cache retention, selection totals, no rescans on selection changes,
  ordinary/stable preview dispatch and busy gates.
- Full suite: 734 tests, 730 passed, two pre-existing local-data session-check
  refusals, two skipped. The affected concurrency file passes separately on
  both exported previous code and current code (8/8 each); no production gate
  was weakened or user session stopped. This full-suite run is not all-passing.
- Internal package smoke passed isolated install, removed-source startup and
  rollback. No network-runtime changes were made in this patch; prior 0.37
  isolated protocol integration evidence is not reclassified as a new run.
- Personal 0.36.1 App and DMG verified: 486 resource hashes, packaged overview
  leaves clean CAC_HOME untouched, ad-hoc signatures and Finder layout pass.
  No real production GUI or authenticated acceptance was performed.
- Previous 0.37 build artifacts remain available; installed App and real data
  are not modified by building or checking this patch.


## Desktop 0.37 — explicit stable slimming (2026-11-11)

- App 0.37.0 / core preview.68. Ordinary cleanup retains its existing policy;
  explicit stable mode defaults to expendable programs/backups, never browser
  caches. Current/archived environments, services, live processes, App leases,
  retained plugin dependencies and unfinished workflows remain protected.
- Existing old incident bundles appear alongside known Firefox cache roots.
  Small network undo records stay protected. Blocked directory sizes are
  measured independently; contained links are not followed for deletion.
- Stable previews bind exact finished-history hashes. Apply marks those small
  journals retired before removing program files. Direct retired rollback is
  refused; complete integration removal validates the final virtual state
  against removal receipts before stopping services or modifying anything.
- Storage suite: 29 passed, zero failed/skipped, including private-plan path
  tampering, current and pending references, retained cookies, old rollback
  rejection and both safe/unsafe final integration removal. Cache and backup
  success fixtures explicitly simulate quiet process inventories in isolated
  children; no actual user file was cleared.
- Swift storage/data-settings/program-version fixtures passed with isolated
  defaults and an empty command sink. Stable mode sends the explicit backend
  mode, selects old backups and leaves cache unchecked.
- Earlier full run before the last two storage cases: 729 passed, zero failed,
  two skipped. Parallel runs exhibited stopped-session refusals (12, then one)
  in pre-existing data tests while other processes were present. The local-data
  file passes alone, 32/32. Production process checks were preserved; test-file
  serial verification avoids sharing the global process inventory. Final full
  serial run: 733 tests, 731 passed, zero failed, two skipped. Skips are not passes.
- Isolated Mihomo integration: all 35 passed, zero failed/skipped. This proves
  local protocol and refusal fixtures, not real provider/TUN/Wi-Fi acceptance.
- Personal App built, ad-hoc signed, exact packaged storage/downloader bytes and
  resource hashes verified; DMG signature, mounting and Finder layout passed.
  Internal package install, removed-source launch and rollback passed. Installed
  App, accounts, real Guard and network settings were not modified. No real GUI,
  authenticated Claude or actual user deletion acceptance was performed.


## Desktop 0.36 — existing storage management and untimed plugin downloads (2026-11-11)

- Storage discovers existing directories without migration or scan writes. Real
  read-only discovery found 204 entries, about 29.05 GiB: 55 private plugins,
  95 desktop snapshots, 51 runtime releases, two downloads and one unknown item.
  Both early plugins without runtimeEntry use a static, never-executed entry
  contract for dependency discovery. No actual user file was removed.
- Storage/installer/review targeted suite: 55 passed, zero failed/skipped.
  Includes 20 storage tests: live/archived/rollback/service/process references,
  baseline pin, runtime dependency retention, stale previews, links, redaction,
  interrupted deletion retry and cross-environment backup deletion preserving
  live data. The successful backup fixture explicitly simulates a quiet process
  list in its isolated child; it is not real-user deletion acceptance.
- Downloader mock-clock tests permit hours waiting for headers and long body
  gaps without abort/retry; explicit cancellation still destroys late responses
  and partial files. Actual local TLS tests retain unknown-CA, hostname and
  altered-content refusal. No real vendor download was used for this change.
- Full Node 22 regression: 724 tests; 694 passed, 28 failed, two skipped. All 28
  failures are existing local-data stopped-session checks blocked by live Claude
  on this development host. Exported unmodified main to a temporary directory:
  the same 28 named tests fail, 15 pass in those three files. No user process
  was stopped and no production gate was weakened. This is NOT a fully passing
  full-suite result; skipped tests are not passes.
- Swift production sources compile. Storage, data/settings and program-version
  controller fixtures pass with an empty command sink and isolated defaults.
  RuntimeStore fixture passes live lease publication with kernel process birth,
  reused-PID rejection, unknown-identity refusal and cleanup-lock admission,
  copy/reuse/integrity/cancellation/symlink checks. App-level download and review
  deadlines are absent; strict-prepare and ordinary command deadlines remain.
- Isolated Mihomo integration: all 35 passed, zero failed/skipped. Fixtures
  prove local protocol/TLS/QUIC and fail-closed behavior, not physical-interface,
  system TUN, real-provider, Wi-Fi transition or authenticated acceptance.
- Internal package install, removed-source launch and rollback pass in temporary
  CAC_HOME; real login/browser/Claude request acceptance was not performed.
- Personal App 0.36.0 / core preview.67 built and locally ad-hoc signed. Bundle
  verification checks 486 resource hashes, exact storage/downloader source bytes,
  read-only packaged storage discovery, licenses and bundled helper signatures.
  The production RuntimeStore publishes real kernel birth data using the actual
  signed helper in a disposable full runtime copy. Personal DMG mounts and passes
  signature, Applications shortcut and Finder layout checks. Older App/DMG
  artifacts retained; installed App, real accounts, Guard and networking unchanged.
  No real production GUI session or authenticated acceptance was performed.


## Desktop 0.35.1 — interface polish (2026-11-09)

- UI-only; core preview.65 bytes preserved from the 0.35.0 bundle.
- Typecheck passed; all 24 Swift verifiers passed, plus verify-license in the
  personal edition. verify-exposure-ui now covers "全部检查" (probe first, only
  with a running background, nothing queued when it does not start) and the
  busy guard on confirmations; verify-status-lifecycle covers the fixed
  recent-project menu slots (missing folders hidden, item count unchanged).
- Not run: the real App window. Layout of the reworked project header, banners
  and the unlocked overview pages during a running command was not inspected on
  screen, and no real check sequence ran against a live Guard.

## Desktop 0.33.3 — reused protected PID (2026-11-06)

- Reproduced the actual stale Firefox PID against installed 0.33.1 and the
  fixed bundle using the same record in a temporary CAC_HOME: installed code
  blocked the other fixture environment; fixed code ignored the reused PID,
  reported Firefox stopped, and preserved the record unchanged.
- The installed native helper refused that system PID; the fixed helper read
  its different kernel start instant, including under controller/network-denial
  sandboxes. No root privilege, ps fallback, signals or name-based admission.
- Syntax passed; unit tests 646 passed, 2 skipped (vendor-specific OAuth entry
  fixtures), 0 failed, 648 total. Native API denial/partial data/PID mismatch and
  EPERM regressions passed. Swift environment fixture passed with an empty sink.
- Isolated package install, removed-source launch and rollback passed. Personal
  App/DMG built; resources, ad-hoc signatures and DMG layout verified. Prior
  0.33.2 App build retained. No installed App or pinned Guard runtime replaced.
- Network integration is NOT fully passed: 32/35 passed; vless-xhttp,
  two-hop ss to reality-vision/plain and two-hop/http failed an immediate
  blocked-after-server-death assertion (observed ready). Baseline commit
  940d6ef7c485f601ef9d3bb9402d90b63a8f2d05 reproduced vless-xhttp and
  two-hop/http; the reality case passed on baseline retest. Guard production
  logic was not changed to satisfy these existing timing assertions.
- Real Claude chat, OAuth, target TUN and adopted runtime privacy verification
  were not performed. New attested code/helper still requires stopped-session
  reverify/reprepare/deploy before use. Details: evidence/desktop-0.33.3-reused-pid.json.

Desktop 0.15.1 / core 2.0.0-preview.14. Party instructions now identify Core
Settings -> Restart Core, and explicitly keep the CC Care hook's Global Enable
off. Verge instructions identify Subscriptions -> current card -> Use, which
forces regeneration. Confirmation buttons name the action for the selected client.
Owned cccare_<16hex> subscription hooks refuse global scope at bind and ongoing
binding validation; existing user-owned global ISP scripts remain supported.

- Core regression: 291 passed, 2 skipped, 293 total, no failures.
- Full-source Swift product journey checks include both client instruction paths
  and the scoped diagnostic. Existing setup/recovery and provider tests pass.
- Incident inspection read local Party 2.0.4 logs, applied journals and scripts.
  ChatGPT's AI route had timeouts before the first CC Care registration. The
  timed-out endpoint matches the cached isp_2 node. This is historical evidence,
  not a live ISP reachability test or proof that every later failure shares it.
- Offline execution of the exact known generated CC Care block preserved all 708
  rules, normal groups, rule providers, proxy definitions, DNS, TUN, IPv6 and mode.
  It added only the dedicated provider selector and loopback listener. No unknown
  user script was executed, and no request to Claude or ChatGPT was generated.
- The CC Care hook was originally registered with global:false, then found with
  global:true. While Party and its core were fully stopped, only that field was
  restored to false, with a deployment journal backup. Original ISP global scope,
  current subscription association and script bytes were preserved. Active Verge
  was not changed; Party was not launched or reloaded. ISP connectivity remains
  unverified and no daily AI selector was changed.

# CC Care 0.15.0 — unified setup and everyday changes (2026-10-25)

Desktop 0.15.0 / core 2.0.0-preview.13. First-use and later changes now render
one configuration journey: software, node, finish settings, check connection.
The same coordinator distinguishes drafts, saved settings, unfinished work and
live route freshness. A saved profile is never treated as finished setup.

Durable preparation completion records the exact profile fingerprint. Dashboard
setup evidence reads current managed script bytes and applied deployment journals;
registration-only records, missing/changed blocks, rollback and interrupted writes
cannot claim an applied outlet. A crash after preparation can recover the next
review step; a newly selected browser or plugin cannot reuse the old target proof.
Remembered UI pages do not advance actual phases. Live matching Guard process,
unexpired route evidence and program checks are required to complete a journey.

- Node regression: 290 passed, 2 skipped, 292 total; no failures.
- Full-source Swift Controller and product journey checks passed, covering initial
  partial setup, reload/restart, draft restore/cancel, Firefox target changes,
  stale/different Guard processes, file drift and interrupted write recovery.
- Script preview reader checks passed: private owner/mode/path, profile boundary,
  exact content, hash changes and symlink refusal.
- GUI fixtures exercised first use, daily use, compact layout, first-use reload,
  draft review, old route success while waiting for reload, and runtime failure
  without restarting first setup. The review action opens the change page directly.
- The final production App was opened and generated the current Party registration
  preview without applying it. Full script and before/after views were inspected.
- Three real client metadata files retained identical hashes. No active Clash
  registration, node change, reload, system DNS/IPv6/TUN change, real Claude request,
  OAuth login, or target-Mac acceptance was performed.
- A restricted initial test attempt could not bind local fixture ports (EPERM).
  The allowed loopback run passed; product security checks were not relaxed.

Ordinary client hookup is automated after review. Adding an extra ISP subscription
is still a manual export/import tool and is explicitly labeled. Advanced paths,
script comparisons, DNS/IPv6 tools, browser details and recovery remain accessible.
Bundle, DMG, offline package and source archive evidence are recorded separately
in the versioned acceptance and release reports.

# CC Care 0.14.1 — visible full-script preview (2026-10-25)

Both first-use connection planning and final fixed-outlet planning now expose
visible Full Script / Before and After buttons. The viewer shows exact complete
script text, a read-only comparison, stage context and an explicit copy action.
The two abstract registration labels are replaced with one plain-language sentence.

Raw script text is stored in private per-profile preview files and never returned
in the new preview command outputs. The UI checks path, ownership, mode, hash and
profile before reading; changed files, public modes and symlinks are refused.
Registration templates and actual outlet scripts are explicitly distinguished.

Node regression: 287 passed, 2 skipped, 289 total; no failures. Full-source Swift
Controller and script-viewer reader checks passed. Exact before/after content,
private output references and final deployment-script previews are covered.
No active Clash mutation, node change, system network change or Claude/OAuth
request is part of this release verification. GUI/package evidence is recorded
separately in the versioned acceptance and release reports.

# CC Care 0.14.0 — guided ordinary-subscription setup (2026-10-25)

Desktop 0.14.0 / core 2.0.0-preview.11. Ordinary users no longer locate scripts
or manually attest association. The app checks persistent client metadata, reuses
Verge subscription extensions, creates missing/scoped extensions, and registers a
separate Party hook after existing ISP overrides. Registration needs full client
exit; the app never quits/reloads the client on its own. Original bytes are journaled
and stale plans, conflicts and symlinks stop before overwriting new work.

- Final Node regression: 285 passed, 2 skipped, no failures (287 total).
- Full-source Swift Controller and product navigation checks passed. GUI fixtures
  exercised Party registration guidance and Verge's automatic association check.
- Production signed App generated the real Party subscription preview. Both real
  clients' metadata were read-only inspected; no live registration was applied.
- Isolated file fixtures covered registration, existing ISP/global preservation,
  Verge empty/shared/global scripts, rollback, and interrupted recovery before
  managed.json exists. An ordinary generated hook accepted the fixed inlet while
  preserving airport DNS and rules. Provider identity survives setup serialization. Automatic node reads refresh a
  saved Party socket after restart, even when the old socket path remains.
- Two earlier full runs hit an old browser fixture's two-second readiness wait.
  The focused repeat passed. The test now waits for an actual report with a bounded
  ten-second deadline and checks process liveness. Final full suite passed. Product
  timeouts and security gates were not relaxed; earlier logs are retained.
- No active client registration, reload, node change, DNS/IPv6/TUN change, Claude
  request, OAuth login, or target-Mac acceptance was performed.

Bundle, disk image and source verification are recorded separately with this release.

# CC Care 0.13.1 — first-use Clash Party node reading (2026-10-25)

Fixed the disabled Read Nodes button when discovery contains multiple Party sockets.
Clicking now re-discovers only the explicitly selected client. A unique running core
with the selected client work directory resolves its current Unix socket. Ambiguous
instances stop with recovery instructions; no client or node is guessed. Manual
controller input remains scoped to the selected client. Missing client selection
returns to the client picker, rather than silently disabling the action.

- Full Swift Controller checks and new first-use state regressions passed.
- Node regression: 271 passed, 2 skipped. The earlier restricted attempt could not
  create local fixture sockets; its log is retained. The local-fixture rerun passed.
- Real read-only Party controller check returned 47 concrete nodes and one provider.
  The actual signed App's first-use button completed a read and listed isp_2.
- No node selection, active-client reload, route/DNS/TUN change, Claude request or
  OAuth login was performed. Installation and bundle evidence is recorded separately.

# CC Care 0.13.0 — provider-scoped ISP verification (2026-10-25)

Desktop 0.13.0 / core 2.0.0-preview.9. Provider nodes are bound to source ID and
concrete node name. The generated singleton selector has an escaped exact filter
and rejecting empty fallback; ordinary profiles, including custom selector roots,
retain their settings. Source discovery never flattens credentials into UI rows.

- Full Swift Controller and product-navigation checks passed; source switches clear
  the concrete choice, missing sources do not select another source, and drafts
  retain the source across restart and configuration changes.
- A real isolated Mihomo v1.19.32 accepted the generated config, transferred data via
  the observed exact inlet/chain, and closed existing connections and refused new
  ones after provider-node removal. All transport was loopback. Country is a fixture.
- Two original Mihomo/DNS integration tests passed. They use local test services,
  not production DNS/TUN or real Claude traffic.
- Source-script generation and export were exercised in the actual App. The exported
  file matched examples/clash-party-isp_2.js byte for byte with mode 0600. Updating
  source settings invalidated the preview. Source/node picker UI was exercised with
  explicitly synthetic inventory.
- Existing ordinary custom selector reuse and unrelated profile edits are covered
  by the final backward-compatibility test.
- Import/MLKEM generation, duplicate-source conflicts, original airport DNS/rules
  preservation, old Guard markers in linked sibling scripts and final runtime DNS
  references are covered by regression tests. Text audits never execute user scripts.
- Initial full-test runs under the old 15-second aggregate file deadline cancelled
  the synchronous local-data suite. The runner limit is now 60 seconds; product
  networking deadlines and protection checks are unchanged. Retain the failed logs.
- No actual subscription fetch, real ISP service connection, active client reload,
  system DNS/IPv6 change, Claude/OAuth/chat request or target-Mac acceptance occurred.

Final counts and packaging checks are recorded in evidence/desktop-0.13-acceptance.json,
evidence/desktop-0.13-bundle.json and the versioned release report.

The previous verification follows unchanged.

# CC Care 0.12.0 — navigation and workflow verification (2026-10-24)

Desktop 0.12.0 / core 2.0.0-preview.8. Five primary sections, searchable feature directory,
first-use fixed navigation, daily workbench status, per-profile durable drafts and change flow,
and categorized backup/recovery hub. Existing tools and route aliases remain available.

- Full Swift-source Controller verification passed, including new persistence, cancellation,
  staged Firefox preparation, manual-reload state and process-ownership completion boundaries.
- Product-experience verification passed: navigation aliases/search, both launcher gates,
  and read-only recovery record routing. New checks: scripts/verify-product-experience.swift.
- Core tests: 250 total, 248 passed, 0 failed, 2 skipped. Skips retain the previous optional
  vendor-source conditions; they are not counted as passes. Local socket tests were rerun
  with process/listener permission after the sandbox rejected loopback binds.
- Real App first-use UI and isolated daily/search/draft/discard/recovery UI inspected.
  Fixture commands do not perform deployment or network actions. Workbench missing-software
  wording was corrected when an unfinished change flow is the actual reason for blocking.
- App built and locally ad-hoc signed. Bundle and DMG details are in the 0.12 evidence files.
- No Claude/OAuth/chat requests, active client reload, TUN changes, system DNS/IPv6 changes,
  or target-Mac deployment were performed. These are not inferred from UI or fixture results.

The previous evidence follows unchanged.

# 验证记录

## 当前：CC Care 0.11.0 / 2.0.0-preview.8

2026-10-24：新增官方兼容插件一键准备。自动下载固定的 2.1.304 darwin-arm64，核对完整归档、47 个文件目录和后端 SHA，存入专用缓存；普通 VSCode 不被降级。首次下载和离线复用均实际通过。正式 App 中实际观察下载进度、中途取消、再次点击重试成功；界面明确区分文件准备和保护已启用。仅下载微软官方插件包，没有访问 Claude 或登录。

使用正式 App 自带的 Node 完整回归：250 项中 248 通过、0 失败、2 跳过（旧版可选 OAuth 测试源码不在安装路径）。安装器 16 项包含真实进程取消、强制中断恢复及并发锁检查。Swift 全 App 类型检查和 Controller、Network、Region、ProjectStore、RuntimeStore 通过；Controller 包括重启后草稿保留、错误提示，以及真实子进程分段进度与最终结果解析。

内置运行时从已校验的官方缓存包出发，完成真实离线隐私检查、专用插件准备、流程恢复和逆序撤销（6 步、3 次部署），没有打开浏览器或账号会话。独立安装包测试通过，移除原安装目录后快照仍可运行及恢复。380 项应用资源和本地签名通过；安装镜像校验及逐文件比对另有记录。App 不携带第三方插件二进制，首次使用需要联网下载。

首次完整目录检查因旧手工研究副本的执行权限与官方包不同而拒绝；已逐个核对 47 文件内容完全一致，固定为官方包原始展开权限，保留失败记录。内置 Node 测试另发现旧测试替身的 shebang 不能包含 App 名称空格，已改用正确引用路径的 shell 启动；全量复测通过。没有放宽产品校验。

目标 Mac、真实 OAuth／聊天、活动 Clash 重载、系统 TUN／DNS／IPv6 仍需分别验收。参考 `evidence/desktop-0.11-acceptance.json`、`extension-install-0.11.json`、`desktop-plugin-gui-0.11.json`、`managed-plugin-workflow-0.11.json`、`desktop-0.11-bundle.json`。新用户直接安装 App 并跟向导操作；源码、Node、Homebrew 和部署 Codex 都不是正常使用前提。

## 历史：CC Care 0.10.0 / 2.0.0-preview.7

2026-10-24 本机验收：233 项自动测试中 231 项通过、0 项失败、2 项跳过（旧版可选 OAuth 测试源码已不在安装路径）；内置运行时相关 20 项通过。Verge 和 Party 的实际安装内核各 2 项隔离集成通过，覆盖本机代理链、TLS、故障阻断、DNS 延后备用/strict 与空 AAAA。双客户端适配的实际控制接口、连接入口、覆写冲突和 Party 动态接口另见证据。

正式 CC Care.app 已实际启动、退出并重开。两款客户端同时安装时不自动代选。界面演示核对了切换后清除旧输入、未保存时禁止启动和状态说明。持久后台状态要求 launchd 与 Guard PID 对应、运行状态和出口证据均有效；实际临时 launchd 服务在退出 GUI 后保持同一 PID，未取得出口时保持阻断，测试结束服务和 plist 已移除。这不代表真实用户配置的活动 TUN 或账号已经验收。

资源清单 378 项、ad-hoc 签名、便携 Node 和独立安装/原目录移除后的快照启动及回滚检查通过。无证书、无 Apple 公证。没有改动活动 Clash、系统 DNS / IPv6，没有访问 Claude 或进行 OAuth。当前插件仅适配精确的 2.1.296 / 2.1.304；未知版本拒绝启动。另一台 Mac、两款客户端实际重载、系统 TUN / DNS / IPv6、真实登录聊天仍需分别验收。

证据：`evidence/desktop-0.10-acceptance.json`、`desktop-0.10-bundle.json`、`desktop-0.10-background.json`、`proxy-clients-local-0.10.json`。可复测：`scripts/verify-proxy-clients.cjs`、`scripts/verify-background-service.cjs --apply-disposable-service`。后者会创建并自动删除一个唯一名称的临时用户后台服务。

## 以下为历史 preview.5 及早期记录

版本：`2.0.0-preview.5`。更新日期：2026-10-23。此记录对应本地开发版本，代码包含未提交的本地改造，不是上游官方发布。

## 已完成

2026-10-24 后台启动修订：CAC 生成的 plist 显式使用 Interactive 与真实 Node Program；对应 plutil 格式及字段回归通过。交接包的独立 Python Guard 模板同步使用真实解释器、-u 和 Interactive，离线部署/回滚测试与修复工具 5 项测试通过。用户在故障 Mac 上确认旧 Python Guard 的后台 CHECK=OK、Claude 实际回复正常；该结果不等于 CAC 全套部署或重启后验收。旧分发包/App 未因源码修订自动更新。

| 检查 | 结果 | 证明范围 |
| --- | --- | --- |
| 运行时、启动脚本、测试和模板静态检查 | 通过 | 文件可解析，基本格式正确 |
| Node 自动测试 | 75 项通过，无跳过 | 既有网络/隐私/部署回归；专用 VSCode API 身份、遥测关闭、配置固定、webview CSP、模块加载边界及旧终端绕过拒绝；浏览器 Guard 前置检查、参数保真、失败无默认浏览器回退、独立配置与回滚 |
| 独立 Mihomo 集成 | 2 项通过，无跳过 | 真实内核代理链与 TLS 探测；DNS 配置结构、延后备用、strict 失败不回退及 AAAA 阻断 |
| npm 安装包验证 | 通过 | 全新目录安装、只读检测、部署、删除原安装目录后继续启动、从私有快照回滚 |
| macOS launchd 文件格式 | 通过 | 生成的 plist 通过系统 plutil 校验；未加载到当前用户的后台服务 |
| 真实原生 Claude 2.1.296 / 2.1.304 | 两版通过 | 禁网沙箱、临时 HOME、不继承 CAC_HOME；实际部署的终端/VSCode shell 包装器与私有快照；Node/Bun API 自检，仅执行 --help |
| 真实插件 2.1.296 / 2.1.304 源码与私有副本 | 两版离线测试通过 | 原目录不改写，真实遥测开关对照，身份 facade，入口/wrapper 漂移拒绝，回滚与再次应用；不等于整扩展已激活 |
| 历史外层禁网沙箱 GUI 试运行 | 失败，证据保留 | VSCode 1.140.0 在外层沙箱内无法初始化 Electron 子进程沙箱 |
| 本机真实 VSCode 独立窗口 | 通过激活与面板创建 | VSCode 1.140.0 + 插件 2.1.304，宿主自检和 machineId/sessionId/CSP 读取；Electron 自身沙箱保持启用，无外层 OS 禁网，未登录 |
| 专用 Firefox 本地测试 | 通过指定路径 | Firefox 158.0.1：WebRTC 关闭、UTC 偏移为零、空 Cookie、代理请求及 HTTPS CONNECT、停止代理后无直连到测试服务、本地回调可用；无真实 OAuth |

集成内核：Clash Verge 附带的 Mihomo Meta v1.19.32，darwin arm64。本轮回归运行时：Node.js v22.22.0；此前 preview.4 另在 v24.13.1 验证。集成使用独立临时配置、端口及本地 HTTPS/HTTP 代理服务，不修改活动 Verge 配置或系统路由。

HTTPS 上游测试确认首先进行 TLS 握手，不发送明文 CONNECT/代理认证；HTTP/SOCKS 的协议和远程 DNS 有独立测试。真实 HTTP CONNECT 与完整可信 TLS 探测在 Mihomo 集成中覆盖。

安装包验证特意删除原安装目录，再从环境启动器运行假 Claude 并完成回滚，避免只在开发目录里成立。

preview.2 根据用户交接包新增 DNS 分层策略。DNS 故障测试使用本地模拟解析器，替换 DoH 的传输层为 UDP 注入 SERVFAIL；生产样例的 DoH URL/固定节点语法通过内核结构校验，但公网 DoH 路由、系统 TUN 与浏览器公网 DNS 路由仍未实测；本版浏览器证据来自单独的本地 fixture。macOS 系统检查只有只读逻辑，未修改本机 DNS 或 IPv6。

## 目标机仍需验收

- 另一台 Mac 的实际 Clash Verge/Rev 配置、持久脚本生效及用户 launchd 服务加载。
- 真实账号登录、终端请求、VSCode 完整面板渲染及其历史/恢复/取消功能；Firefox 真实 OAuth、验证码、SSO 与回调兼容性。
- 活动 TUN、DNS/fake-IP、IPv6、睡眠唤醒/换网、开发工具及多环境真实并发。
- Intel Mac 和其他 Node 22+ 版本：设计支持，当前未实机验证。
- 从官方服务器下载完整 Claude binary：本轮未执行；版本下载逻辑使用模拟 manifest、数据和错误校验和测试，当前网络未能完成官方 manifest 的独立读取。

本版的 Guard 网络承诺限于受管 HTTPS CONNECT 路径。privacy verify/enable 提供指定 API/命令的进程级指纹适配；原生帮助命令的 applicationReads 为零，自检不能替代登录后请求审计；本版另有真实插件激活/面板创建证据。严格系统防火墙、原生 IOKit/FFI 全覆盖、整个编辑器及浏览器全部网络隔离、自动主备和远程插件后端均未验收或不支持。详见 docs/protection/DEVICE_PRIVACY.md、docs/protection/BROWSER_LOGIN.md 和 evidence/。

## 复现

```sh
npm ci --ignore-scripts
npm run check
npm test
CAC_MIHOMO='/absolute/path/to/verge-mihomo' npm run test:integration
npm run pack:release
npm run test:package
```

没有设置 CAC_MIHOMO 时，集成测试会跳过；跳过不能算通过。实际交付文件和 SHA256 以 `dist/release.json` 及相邻校验文件为准。最终目标 Mac 的结果应新增独立报告，不覆盖本记录。


## Desktop 0.29.0 / core preview.42

Final serial runtime regression: 535 tests, 533 passed, 2 skipped, 0 failures.
The 10 loopback Mihomo integrations passed. Swift environment, account and
controller fixtures passed; the temporary-data native UI rendered the new audit
entry and result. Bundle signature/resource checks, packaged local-data flow,
packaged native protection and account observation checks passed. One parallel
run retained three conservative local-data refusals; the final serial run passed
without weakening stopped-session checks.

Actual supported native 2.1.304 auth-status used A/B/A temporary config namespaces
matching the credential adapter. It ran with denied network and denied real
Keychain CLI, using a recording security fixture. Target config files were
unchanged. Exact-service deletion, sibling/global preservation, metadata changes,
old-plan refusal and interrupted recovery use synthetic Keychain fixtures.
No real credentials, accounts or environments were deleted; real multi-account
online switching, actual Keychain deletion and OAuth remain separate acceptance.
See evidence/desktop-0.29.0-upgrade.json and macos/账号保存切换与删除-0.29.md.


## Desktop 0.30.0 UI review

Pulled origin/main through 5a59354 and reviewed the workbench/navigation changes.
Fixed newly selected folders having no visible row launch actions, stale search
results on Return and setup overriding explicit tool navigation. Moved the first
setup action above the welcome explanation.

Runtime regression: 535 total, 533 passed, 2 skipped. Seven Swift checks passed
(workbench, controller, web entry, lifecycle, environments, product navigation,
project store). Actual native fixtures verified compact workbench rendering, new
folder selection, search click/Return and stop confirmation/cancellation.
The signed App and resource manifest passed package checks.

Installed GUI 0.30.0 while preserving preview.42 core bytes and release identity.
Mihomo's regenerated ad-hoc signature alone changes its identity: the UI-only
build reference option verifies the prior full manifest, exact core sources and
all Mach-O sections before retaining the prior signed engine. No trust gate was
relaxed; source or code differences refuse reuse. Account settings, identity,
adapters, service definition and dedicated process PIDs stayed unchanged.
No real Claude request, OAuth flow, account deletion or network change performed.
See evidence/desktop-0.30.0-ui-review.json.


## Desktop 0.30.1 first-use and environment return

Removed the unsupported inference that an empty catalog with the default work ID
proves old CAC data exists. All unconfigured workbenches now offer normal setup.
Returning from global help/archive pages is handled before the same-environment
short circuit, without reloading or overwriting the current draft.

Seven Swift checks passed, including fresh-install same-ID returns from help,
app settings, archives, setup and data pages; unfinished node/country/step values
are preserved, busy writes still refuse navigation, and different-environment
selection retains the existing launch admission. Native fresh-Mac fixture
verified welcome, help -> default environment, archives -> default environment,
and direct setup entry. The fixture has a command sink and performs no network,
account or service operations. npm run check passed.

Core runtime/bin/src and package files remain unchanged at preview.42. This
release does not validate target-Mac OAuth or modify Clash/system networking.

The signed 0.30.1 App/resource checks and DMG build passed. UI-only reference
validation preserved exact preview.42 core identity. Installed the new App with
a recoverable copy of 0.30.0; existing settings, identity, selected credential
files, privacy records, wrappers, service definition and recorded dedicated
process PIDs compared equal before and after replacement. No Guard or dedicated
Firefox restart was requested or performed.


## Desktop 0.30.2 explicit browser-protection recovery

Observed the existing environment's Firefox as positively stopped while its
Guard retained CC_PROTECTION_FIREFOX at process-identity stage. The monitor
latches integrity failures, and desktop ready only waits on the existing Guard.
The first identity inspection failure's trigger was not established.

After confirming no dedicated CLI/editor/browser session remained, restarted
only this environment's existing deployed service and used ordinary ready.
Real Guard returned fresh ready, protection verified, browser stopped. Account,
identity, managed settings, attestation, wrappers and service definition hashes
stayed unchanged; no real Claude/OAuth request or Clash/network change.

UI now offers an explicitly confirmed restart. The coordinator reads a current
same-environment live snapshot with matching service PID and typed Firefox
failure, requires positive browser exit, then stops only that service and
continues through ordinary launch admission/ready. Acknowledgment grants no
readiness. Unknown/closing, expired/malformed evidence, changed cause/PID/target,
cancellation and failed steps refuse continuation. No automatic latch reset.

Eight Swift checks passed, including the coordinator's recording command/refusal
fixtures. A real native UI fixture verified the action, explanation and cancel.
The new UI coordinator itself was not used to force another live failure.
Signed bundle/resource checks and UI-only core identity preservation passed.
Installed 0.30.2 while preserving the recovered background process PIDs and
adapters. Core preview.42 is unchanged. See
evidence/desktop-0.30.2-browser-recheck.json.


## Desktop 0.30.3 / core preview.43 download audit

Friend's exact subscription/error/version was unavailable; do not claim this
reproduces that network. Code review found the pinned 125,077,706-byte VSIX
was bounded by a 180-second total timer, independent of forward progress, and
no automatic retry existed. Subscription fetch had a 20-second total budget;
raw link indentation and Brotli/deflate responses were unsupported.

Fixes: one 15-minute VSIX budget, 45-second header/inactivity limits, at most
one from-zero retry on transient transport/status failure via the second exact
reviewed official URL. Version, archive SHA256, tree/native pins, TLS, size and
redirect restrictions remain. No retry for cancellation/certificate/hash/format
failure; no resumable download claim. GUI shows the retry and allows a longer
operation budget. Subscription fetch now has 60-second total/20-second idle
limits, bounded gzip/deflate/Brotli, trimmed URI lists, top-level node arrays
and actionable HTML/fake-IP refusal. Remote HTTPS/public address and same-origin
redirect requirements remain; no implicit proxy/DNS fallback or subscription
script/rules installation.

Final serial runtime regression: 543 total, 541 passed, 2 skipped, 0 failures.
Eight Swift checks passed, including retry text and clearing the old progress
percentage. Full official Marketplace download to an isolated temporary cache
passed archive/hash, tree and native pins, extraction and offline cache reuse.
Vendor Claude was not executed. Final signed bundle/resource checks and packaged
local-HTTP subscription flow passed; no actual provider/TUN/OAuth acceptance.
One initial fixture asserted the old error wording; updated its assertion to
the new safe message and final full regression passed. A packaged verifier was
first given a relative path and refused before work; the required absolute-path
run passed.

Generated 0.30.3 installer; did not replace /Applications/CC Care.app, restart
Guard, update managed adapters, read a real subscription or modify Clash/system
networking. This changes core identity: existing environments must complete
normal native/plugin/wrapper/service preparation/deployment before adoption,
with explicit shutdown authorization for active dedicated work. Do not use the
UI-only runtime preservation option. See
evidence/desktop-0.30.3-downloads.json.


## Desktop 0.30.4 simplified drag-install image

DMG packaging now saves Finder icon view, a 640x280 window, fixed 104-point
icons and a built-in arrow background. Only CC Care.app and the Applications
shortcut are visible at the disk root. Loose root Markdown and scripts have
been removed; Help inside the App remains available. Build-only Python tooling
is version-pinned; no Finder AppleScript or global preference changes.

Read-only mounting verified the exact visible content, shortcut target, icon
coordinates, view options, background and App signature. The full resource and
local ad-hoc signature checks passed. A real compact native fixture screenshot
verified the 内测版 badge beside the brand with no name/refresh overlap.
Core preview.43 source and release identity equal the signed 0.30.3 reference;
no runtime change or fresh network/OAuth acceptance is claimed. The existing
installed App and protection services were not replaced or restarted.
See evidence/desktop-0.30.4-installer.json.


## Desktop 0.30.5 persist project additions

ProjectStore.add immediately persists a normalized folder in the current
environment with optional addedAt, without lastOpened or launching programs.
Duplicate selection preserves its original pin, mode and dates; opening alone
updates lastOpened. Existing v1 records without addedAt remain readable. Saved
previous selections are adopted into their own project index on load. Adding
failure retains the old list/selection and refuses accidental old-folder launch.
The existing 20-unpinned/20-pinned limits and default six/show-all remain.

Eight Swift checks passed. New coverage includes multiple unopened additions
reloaded from the same store, no fabricated opening dates, duplicate metadata,
old v1 compatibility, capacity admission, environment isolation, corruption
preservation, deletion without project modification and failed-selection refusal.
A real native compact fixture added two folders through the file picker without
launching either; both stayed visible beside the original project rows.

Signed App/resource and read-only DMG layout checks passed. Preview.43 source
and release identity were preserved from the installed signed 0.30.4 reference.
Installed 0.30.5 after quitting only the idle UI, keeping a recoverable old App.
Actual saved project count moved from one to two by retaining the previous
selected unopened folder. Existing config, identity, selected account files,
adapters, service definition and recorded process PIDs compared unchanged.
Actual installed UI loaded the saved environment and displayed protection ready.
No Guard restart, real Claude/OAuth request or Clash/system network change.
See evidence/desktop-0.30.5-projects.json.


## Desktop 0.30.6 / core preview.44 certificate trust for public VSIX downloads

The target Mac reported unable to get local issuer certificate. The old Node
downloader did not explicitly include macOS trusted CA certificates. This is a
confirmed compatibility gap, not proof of the other Mac's exact certificate
chain or network cause; no target chain or remote-machine acceptance was seen.

Only the exact reviewed official VSIX requests now receive a per-request union
of bundled and macOS trusted CA certificates. No global Node trust options or
defaults are changed, no Keychain imports/exports, and inherited extra CA files
are not adopted. Certificate/hostname checks, fixed archive/tree/native pins
and no-retry-on-certificate-error remain. Known certificate failures now carry
a safe error code and Chinese guidance, separate from timeout messages.

Full serial regression: 545 total, 543 passed, 2 skipped, no failure. Eight Swift
checks passed. Real local TLS server tests validate the new scoped trusted CA
path and reject an unknown CA, wrong hostname and changed payload, including
with inherited NODE_TLS_REJECT_UNAUTHORIZED=0. Final bundled Node 22.22.0 passed
the two targeted TLS fixtures. Actual scoped options contained 160 CA entries,
required ordinary hostname checking and left global default CA bytes unchanged.
Actual full official download using the App's bundled Node passed pinned archive,
source/tree/native audit, extraction and offline reuse. No Claude code executed
or OAuth tested. Signed bundle/resources and read-only minimal DMG checks passed.

A restricted tool CA-store query failed SecItemCopyMatching -50 then exited 139;
the identical bundled Node query outside the tool restriction succeeded (146
bundled, 14 system CA entries). Retain both outcomes and do not label the former
a reproduced target-Mac failure.

Built 0.30.6 installer only: existing installed App, Guard/adapters, accounts,
identity, node, Clash and system network were not updated. Core identity changes
to preview.44; existing environment adoption retains ordinary preparation and
deployment/session rules. The other Mac must retry to establish acceptance.
See evidence/desktop-0.30.6-download-certificates.json.

## 0.30.7

订阅 HTTPS 下载采用请求范围内的 macOS 信任证书，错误显示具体类别；不关闭证书验证。修复旧浏览器 PID 被系统复用时造成环境切换和启动阻塞。保留 0.30.6 的插件下载证书改进。OAuth 诊断候选未纳入，不能把该版说成已修复授权 400。

完整串行回归 547 通过、0 失败、2 跳过；代理集成 10/10 通过。最终包的签名、依赖、订阅、环境及离线原生绑定验证通过；DMG 挂载检查仅有 App 和 Applications、箭头及固定布局。本机安装版仍为 0.30.5，打包不自动覆盖或升级活跃保护。详见 evidence/desktop-0.30.7-release.json。

## Desktop 0.31.0 / core preview.46 — explicit two-hop TCP

- Adds separately reviewed intermediate/final node selection, source hash and
  inode checks on both, independent explicit encrypted endpoint DNS pins,
  immutable saved copies, physical route binding to the intermediate, final-only
  target/DoH selector and no fallback. Old direct profiles and optional drafts
  remain compatible. Two-hop refresh requires reviewing both sources.
- Guard retains final app source-port/inlet/chain checks and verifies fixed
  transit inventory plus actual Inner connection to final IPv4/port. Local
  fixture uses real bundled Mihomo and encrypted HTTP intermediate/VLESS final;
  succeeds with observed two hops, refuses intermediate/final certificate or
  final authentication errors, blocks after either intermediate or final death.
- Full serial regression: 557 passed, 2 skipped, 0 failed (559 tests). After final
  review/selection wording changes and dual-domain test addition: 43 targeted
  tests passed. Eleven native model suites passed, including transit payload,
  stale-preview invalidation and old draft decoding. Final App compiled.
- Same real two-hop scenarios passed again with the final App's bundled Node,
  core and Mihomo. Signed bundle/resources and mounted minimal DMG passed.
  Stable shipped privacy files match 9d6f7ae; experimental OAuth diagnostic is
  excluded by the checked release staging helper. It is not an OAuth fix.
- Retained initial failures: restricted tools could not inspect process identity
  or initialize AppKit (exit 133); normal execution passed. An initial full run
  overlapped integration fixture processes, causing a local-data guard refusal;
  full serial rerun without those fixtures passed. No gates were relaxed.
- These are local fixture/package checks, not real airport/VPS, Claude login,
  DNS leak or actual TUN coexistence acceptance. No live App replacement,
  environment preparation, account changes, Clash or system network mutation.
- Evidence: evidence/desktop-0.31.0-two-hop.json. Guide:
  macos/两跳中转怎么用-0.31.md. New core needs ordinary stopped-session reprepare
  and deployment before an existing environment uses the capability.

## Desktop 0.31.1 / core preview.47 — separate hop imports and AnyTLS consent

- Read-only Party audit found 45 AnyTLS entries, all requesting skipped certificate
  verification; all 45 pass full schema validation after explicit strict-copy
  normalization. Party also contains one supported VLESS in isp_2. Both source
  files remained byte-identical. No real provider TLS handshake was attempted.
- Separate transit reader, client cache, node list, source and environment-tagged
  results; final reader remains independent. Party/Verge/subscription/file may
  be used in either role. Subscription catalog is per-environment shared data,
  but selection/add continuation is role-specific. Choosing another client no
  longer discards that role's previous client inventory.
- Inventory distinguishes unsupported configuration from AnyTLS that can be
  imported with certificate verification. Ordinary unsafe nodes still refuse;
  explicit per-hop verifyTLS consent sets only the private copy to false for
  skip-cert-verify and persists through endpoint DNS, previews, apply and refresh.
  Never modifies the original source or disables verification. Invalid actual
  provider certificates remain errors; selection is not network acceptance.
- Full serial runtime: 560 passed, 2 skipped, 0 failed (562). Final targeted
  regression: 66 passed. Eleven native model suites passed, including Party
  transit + Verge/Party final, stale results, old draft compatibility and the
  off/on switch path. Native App compilation passed.
- Actual HTTP TLS→VLESS fixture passed. New actual AnyTLS→VLESS fixture passed
  normal traffic, either hop death, intermediate and final certificate-pin
  refusal, final untrusted certificate refusal and either hop authentication
  refusal. Repeated all AnyTLS scenarios using the final App's Node, runtime
  and Mihomo. No test sends traffic to public websites.
- First fixture run refused certificates outside the core's safe directory;
  copied fixture certificates into the private directory without changing that
  restriction. A build overlapped edits and refused changed Swift inputs; the
  frozen final build passed. These failures were not softened in production.
- Final signed resources, staged stable privacy exclusion, bundled guide,
  readonly-mounted minimal DMG and checksums checked. Installed App, live Guard,
  accounts, source files, Clash and system network untouched. Real airport/VPS,
  TUN coexistence and authenticated Claude acceptance are still separate.
- Evidence: evidence/desktop-0.31.1-imports.json.

## Desktop 0.31.2 — private preview continuation (UI only)

- Observed installed 0.31.1 with original two-hop draft: progress said private
  preview completed, but the node-step card still showed shared preview action.
  A separate reproduction encoded identical Swift values 200 times: 125 JSON
  variants before sorting, one variant with sorted keys.
- Private drafts now use the private confirmation/save component on every
  relevant page, independently of shared profilePlanID. Transit input keys use
  sorted encoding. Positive edits and expiry still invalidate previews. Missing
  nodes, source refresh, TLS confirmation and interface show specific guidance.
- Eleven native model suites passed; added checks repeat unchanged input and
  preview currency 200 times, accept private plan results, reach the ordinary
  save confirmation, reject changed transit and explain absent prerequisites.
  No backend changes: retain preview.47, reference core bytes and signing identity.
- Signed App/resources, readonly-mounted minimal DMG and checksum verified.
  Backed up installed 0.31.1 and updated only the UI to 0.31.2 after exiting the
  App. Dedicated sessions and background were not stopped or updated.
- Actual GUI acceptance: retained same transit/final draft, reloaded its same
  Party isp_2 inventory, restored previously selected endpoint DNS consent and
  generated the same two-hop preview. “保存连接并准备保护” visibly appeared on the
  original node page. Left it for the user; no apply, reprepare or deployment,
  Claude/OAuth request, Clash or system-network modification was performed.
- Evidence: evidence/desktop-0.31.2-preview-continuation.json.

## Desktop 0.32.0 — schema-derived node policy (core preview.51)

- runtime/node-schema.json is generated from the vendored Mihomo 1.19.32 source;
  test/node-schema.test.cjs fails when it is stale or a refused field disappears.
- Unit: 575 tests, 534 pass. The 39 failures are the identical pre-change list
  caused by this tool environment (sandbox_apply, process listing, ditto).
  No new failures.
- Wire (bundled Mihomo client and server, loopback): existing 22/22; new 11/11
  for SS obfs/shadow-tls/smux, legacy VMess, VLESS XHTTP, Reality Vision with and
  without MLKEM, and two-hop SS/AnyTLS transit to Reality Vision with and without MLKEM.
- Fixed the Trojan SNI field (sni, not servername) in link parsing and domain pins.
- Not established: real airport/VPS, physical interface, TUN, Claude or OAuth.
- Evidence: evidence/desktop-0.32.0-node-policy.json.

### Main merge review — 2026-11-01

- Reproduced and fixed a plugin ECH validation-order bug: string/number true
  switches were checked before SS plugin options were normalized. All active
  plugin options now undergo local-file/extra-DNS checks in their canonical form.
- Added regression coverage for v2ray-plugin/gost-plugin switch spellings, static
  ECH, local certificate refusal and fields ignored by the actual plugin.
- Final full-test and local-wire results are recorded in
  evidence/schema-node-policy-merge-review-2026-11-01.json. These checks do not
  modify the installed App, active environments, Clash or system networking.

### Desktop 0.32.1 share links through Mihomo's converter — 2026-10-31

- Added `cccare-convert` (GPL-3.0, vendor/mihomo-convert) built from the bundled
  Mihomo 1.19.32 source with Go 1.26.8. `scripts/build-convert-helper.sh --check`
  reproduced SHA256 ceb6c1c9…c377 from an empty Go build cache, before and
  after committing. The first build stamped the git revision into the binary
  (Go -buildvcs) and changed on commit; the script now passes -buildvcs=false.
- `test/link-convert.test.cjs` compares the JS parser and the converter through
  node-policy over 55 links (all links used by existing tests plus SS plugins,
  SSR, hy2 mport, XHTTP, httpupgrade, legacy VMess, Trojan sni/peer, ECH,
  insecure flags, SS+TLS, socks/http). Every difference has a written
  expectation; 17 links keep the JS result because the converter would drop a
  declared parameter or produce a node its own core cannot run.
- Unit tests, run with all CAC_* variables, NODE_OPTIONS and privacy shims
  removed and a temporary CAC_HOME: main 577 tests / 36 failures, branch 587 /
  36 failures; the failure lists are identical (sandbox_apply and process
  listing denied by the tool environment).
- Wire tests with the bundled Mihomo: 30/30 on main and branch; tcp-protocol
  14/14 when given a 15-minute file timeout (it exceeds 180 s run serially on
  both sides).
- Packaged app built in a separate worktree: verify-mac-bundle passed; the
  helper is ad-hoc signed, listed among native components, its manifest holds
  the signed digest with `buildSha256` preserved, and the app's own node
  converted links in app mode.
- Earlier runs inside a live CC Care session inherited the real CAC_HOME and
  left 11 `sub_*` fixture environments and a stale installer lock in ~/.cac;
  they were verified as fixtures and removed. Not established: real airport
  subscriptions, VPS, TUN, Claude or OAuth.
- Evidence: evidence/desktop-0.32.1-link-convert.json.

## Desktop 0.32.2 — engine identity after App replacement

- Reproduced the installed environment's saved engine hash mismatch. The service
  repeatedly exited before binding its status port, while the launcher reported
  only a generic missing-status timeout.
- Added explicit immutable engine preparation before privacy verification, with
  normal stopped-session, source, incoming-hash and deployment-journal checks.
  Startup now checks the executable identity before loading KeepAlive.
- Full regression: 589 pass, zero failures, two skipped. Packaged seven-step
  preparation completed in two empty environments with real offline binaries.
- Installed the repair and completed the ordinary seven-step preparation and
  deployment for the affected environment. Guard and UI show a fresh verified US
  exit; original node chain and tracked account/identity files were preserved.
- No Claude/OAuth request, authenticated reply, Clash change or system-network
  modification was performed. See evidence/desktop-0.32.2-engine-upgrade.json.

## Desktop 0.32.3 — informative account display

- Reproduced the system/temporary HOME Keychain metadata lookup difference.
  With system HOME, the supported native offline status reports logged in and
  matches this environment's local account metadata. Network and real login
  writes remain denied; only display metadata is returned.
- Account matching, absent login and read failures are advisory. Startup and
  Guard admission retain directory ownership checks but never run the observer
  or require binding. UI binding controls and the mandatory account todo were
  removed. Full email is local display only; caches/logs remain masked.
- Account/auth/isolation targeted tests: 52 pass. Display/desktop targeted:
  29 pass. Compiled Swift account UI and operation-output redaction passed.
  Full regression: 593 pass, two existing local-data session-detector failures,
  two skipped; standalone local-data rerun: 30 pass.
- Installed and normally prepared/deployed the update; real UI shows the
  account and a fresh verified US route. Login, identity and node chain retained.
  No real account switch, authenticated request or Claude/OAuth request tested.
- See evidence/desktop-0.32.3-advisory-account-display.json.

## 2026-11-01 — desktop 0.32.4 paired program versions (preview.55)

- Central reviewed catalog replaces independent extension/backend/download pins;
  adds official macOS arm64 2.1.314 while retaining 2.1.304 downloads and existing
  2.1.296 manual support. Official VSIX downloaded only to temporary storage;
  archive, native binary and complete extracted tree pinned independently.
- New version panel displays selected plugin and CLI, recommended reviewed
  release, download-only actions, exact pair preview and per-environment rollback.
  Saving starts normal preparation; service deployment and route checks remain
  separate. Both native and protected extension auto-updaters are disabled.
- Rollback changes only program pointers in the current profile, rechecks retained
  code and requires stopped sessions. No account, identity, cookie, conversation,
  workspace or routing backup is restored. Unit tests cover stale profiles,
  changed programs, loaded services, scoped records and unavailable rollback.
  An idle failed preparation of this exact version can be ended during explicit
  rollback; running or unrelated preparations refuse before any program write.
- Full final regression: **602 passed, 0 failed, 2 skipped / 604 total**. Installer
  tests: 23 passed; targeted account/credential/version/plugin tests: 44 passed.
  Production Swift model version-flow test compiled and passed; App compiled and
  its signatures/resources verified. Existing unused-result Swift warning remains.
- Official 2.1.314 real-source telemetry gate/browser entry and native offline
  privacy verification passed. Automated empty-profile VSCode 1.143.1 panel test
  passed, including sidebar/editor rendering, timezone, language, geolocation and
  WebRTC checks, with rejecting proxy and Electron sandbox retained. This is not
  OS-wide isolation or authenticated request acceptance.
- Real official programs completed **2.1.304 -> 2.1.314 -> 2.1.304**, three normal
  seven-step preparations in a disposable environment; identity, route and
  synthetic user-data markers preserved. New native offline account status works.
  Fake Keychain probe confirms both 2.1.314 service names retain the reviewed
  directory hash. Native secret lookups were answered by a fake command, not the
  real Keychain; deletion tests use synthetic entries only.
- Packaged runtime prepared two fresh environments using 2.1.314 successfully.
  No user account, service start, public request or GUI window in that test.
- Installed 0.32.4 after confirming no dedicated user windows; retained an App
  backup, normally reprepared/deployed the existing environment, and restored a
  fresh ready/verified US route. Its selected Claude programs remain 2.1.304.
  Account metadata, identity and route hashes preserved. No Claude/OAuth request,
  login, real account switch, Clash or system-network modification performed.
- DMG verified: only CC Care.app and Applications, arrow background, no root
  Markdown. See evidence/desktop-0.32.4-paired-program-versions.json,
  evidence/vscode-extension-2.1.314.json and evidence/vscode-region-2.1.314.json.

## 2026-11-01 — desktop 0.32.5 connection-check certificates (preview.56)

A fresh remote Mac reported `unable to get local issuer certificate` at final
Guard validation, using a VLESS TCP node with Reality. Confirmed code findings:
exit probe TLS used Node defaults without explicitly loading macOS trusted roots;
subscription acquisition already handled system trust separately. The inventory
retained Reality but the UI label omitted it. These findings do not establish the
remote machine's actual certificate chain or root cause.

`tls-trust.cjs` now supplements existing Node trust with Mac trusted roots for
exit, region and service-check TLS connections only. Explicit Node trust behavior
is retained; no global defaults or system certificates are modified. Verification,
hostname checks and TLS 1.2 minimum remain enabled. Certificate errors identify
purpose, host and an allowlisted error code, without issuer/certificate content,
account data or URL parameters. No AIA fetch, alternate route or direct retry.
VLESS inventory rows with Reality now display `VLESS · Reality · TCP`.

Final unit regression: **604 passed, 0 failed, 2 skipped / 606 total**. Targeted
network/region/trust tests: 22 passed. A real loopback CONNECT/TLS test reproduced
an issuer failure, accepted the same leaf with a synthetic system-trusted root,
and still refused unknown roots and a mismatching hostname. Real bundled Mihomo
loopback chain, TLS probe, peer death and fail-closed integration passed. The
production Swift node struct passed Reality/plain-label checks; App built signed.
No public destination, actual VPS, real account or remote machine was tested.
The local working installed App/background and Clash were left unchanged.
See evidence/desktop-0.32.5-check-tls-trust.json. Remote acceptance remains pending.

## 2026-10-31 — desktop 0.32.6 one TLS trust source and explicit node trust (preview.57)

Audit after the fresh-Mac subscription import failure. Confirmed code findings:
node-address DNS-over-HTTPS and the CLI Claude downloader verified without Mac
roots; three copies of trust construction existed; the exit check had a single
probe service, so its certificate failure looked like a wrong exit; automatic
certificate relaxation covered only AnyTLS.

All runtime HTTPS/TLS clients now use `tls-trust.cjs` scopes. The exit probe
falls back once to `1.1.1.1` only on probe-service failures, never on a country
mismatch. Guard status names a checking-service certificate failure, and the
connection page offers a read-only certificate diagnosis (clock, Mac roots,
local interception, node-path interception). Node certificate failures are
recorded; trusting or withdrawing trust for the fixed node is an explicit
confirmed action that regenerates and reloads the engine config.

Unit suite: **623 total, 585 passed, 36 failed, 2 skipped**. The 36 failures are
the identical list on main (dc90bd0, 606 total) in the same run environment, a
live CC Care session whose sandbox denies nested sandbox/process-identity tests;
all 17 new tests pass. Local PKI + CONNECT tests cover fallback, no fallback on
wrong country, interception detection with zero requests to the replaced server,
and trust/untrust reload with file restoration. App built and bundle verified.
No public destination, real node, account, installed App or Clash was touched.
See evidence/desktop-0.32.6-tls-trust-and-node-trust.json. Remote acceptance pending.

## 2026-11-01 — desktop 0.32.7 资料与备份 / 设置与帮助 layout

Confirmed issues before the change: 排查问题 › “我更新了 Claude 插件” did not
navigate; ⌘K sent the project sharing check to the wrong page; exporting a
backup depended on a picker in another card without saying so; deleting the
viewed environment landed on 设置与帮助; rollback, interrupted-change recovery,
Mac network restore, residue checks and backup lists each existed in two places.

Layout follows the confirmed prototype (see macos/资料与设置改版-功能位置对照.md).
No runtime command, backend behaviour or confirmation text changed; existing
actions are reached from new places. Swift verifiers: 20 run, 18 passed; the two
failures (verify-desktop-controller:201, verify-recovery-ui:22) fail identically
on main. New scripts/verify-data-settings-ui.swift covers routes, search entries
and sheet binding. Pages were rendered offline with fixtures; sheets were not
rendered. App built and bundle verified. No installed App, environment, Clash or
system network setting was touched.

## 2026-11-01 — desktop 0.32.8 concurrent VSCode startup leases (preview.58)

A remote Mac reported ENOENT at lstat of region/sessions/<pid>-<token>.json
before its first Claude message. Deterministic local fixtures reproduced the
same failure when an owner released a listed lease, a second scanner reclaimed
the same stale lease, or a peer read an incompletely written lease. The exact
remote process schedule was not observed.

Only missing listed records and already-removed stale region leases are now
tolerated. Region and global session records are written outside their scanned
directories and atomically published complete. Unsafe/malformed/unreadable
records, unknown live process identity and changed region bindings still block.
Read-only environment inspection follows the same disappearance rule. No OAuth
usage endpoint is classified as telemetry; real account usage was not requested.

Targeted tests: **59 passed, 0 failed**, including deterministic races, four real
parallel short-task workers, production privacy parent/child binding and existing
region/Guard/VSCode regressions. Full suite: **636 total, 607 passed, 27 failed,
2 skipped**. The 27 failure names exactly match the previous 0.32.6 local run;
all involve cleanup refusing active Claude/VSCode/Firefox processes (25 direct
refusals and two assertions receiving that refusal instead of another error).
No active user session was closed to bypass this guard. Static checks passed.
See evidence/desktop-0.32.8-startup-session-races.json. Remote Mac acceptance,
real OAuth/usage and authenticated Claude replies remain untested. Installed
App, live environments, accounts, Clash and system network were not modified.

## 2026-11-02 — merge ui/setup-journey-polish, desktop 0.32.9

Merged the two setup-journey UI commits (through 2e43586) onto current main
5819134 without conflicts. Runtime/bin/src and core preview.58 are unchanged;
the concurrent startup-session fix remains included. Reviewed the setup stage
mapping, return navigation, stop/write actions and updated stale test assertions.

All **20 Swift verifier programs passed**, including desktop controller,
product setup journey, private-engine setup, recovery, data/settings navigation,
environment switching, subscription import and launch controls. They ran as
separate invocations of one locally compiled test runner with the original
verifier entry bodies unchanged. Static checks passed. No computer-use or real
OAuth/Claude traffic test was performed, and no installed App, active session,
account, Clash configuration or system network setting was changed.

Desktop 0.32.9 compiled and passed bundle verification (465 resources, ad-hoc
signature). UI-only runtime preservation verified matching core bytes, engine
code sections and release identity against the previous 0.32.8 distribution.
The read-only DMG check passed: only CC Care.app and Applications visible,
Applications shortcut, arrow background, Finder layout and signature valid,
zero root Markdown files. These are local package checks, not another Mac's
installation or real login acceptance.

## 2026-11-02 — merge feat/nonessential-requests, desktop 0.32.10 (preview.59)

Merged 8851cf4 onto main's 0.32.9 setup UI. The only merge conflict was two
appended AGENTS.md sections; both were retained, with the new backend version
explicitly superseding the earlier UI-only preservation instruction.

Each environment may opt into Claude non-essential requests. An absent setting
still blocks them. The switch is shared across terminal launch, verified
privacy injection and VSCode backend variables; telemetry/error-reporting
variables, destination blocks, proxy/route policy and account isolation remain.
Review fixes remove inherited VSCode copies of the switch when allowing,
classify the desktop command as a write, refresh status and enter normal
preparation after an actual profile change. A changed profile invalidates the
sealed plugin policy, so the UI explicitly requires preparation and deployment,
not only a Guard restart. A no-op save does not force preparation.

Full local suite: **637 total, 608 passed, 27 failed, 2 skipped**. The 27 failure
names exactly match the previous 0.32.8 local run (active-session cleanup safety
refusals); no new failure appeared. The new policy case passes for all three
launch paths, inherited variables, unchanged telemetry blocks, per-environment
scope, identity preservation and invalid values. All **20 Swift verifier
programs passed**, including policy-result refresh/preparation/no-op handling.
Static checks passed. Real usage replies and authenticated requests remain
untested; no account, active environment, installed App, Clash or system network
was changed. This is a backend update and requires normal stopped-session
preparation/deployment when installed; the old preview.58 runtime is not reused.

App compilation and bundle checks passed (465 resources, core preview.59,
ad-hoc signing). DMG verification passed with only CC Care.app and Applications
visible, the arrow background and saved layout intact, and zero root Markdown
files. Target-Mac installation, actual usage responses and real login were not
tested by this merge/package task.

## 2026-11-02 — desktop 0.32.11 preparation recovery controls

Confirmed UI defects: write commands invalidate backgroundLoaded, hiding Stop
in the preparation banner; workflow errors were displayed below software rows
and could be obscured by later generic status messages. Some Chinese stop
errors fell through hint() to a generic instruction to inspect details.

Existing environments now perform read-only session inventory before starting,
resuming or repairing preparation. Loaded Guard or dedicated sessions show an
inline blocker and retry on the same page; unreadable inventory refuses the
continuation. It never closes windows, stops services or bypasses backend write
admission. The exact-command continuation is single use and discarded on cancel
or environment change. Stop remains available when the preparation state is
unknown. Workflow failures remain in the top banner, identify the failed step,
scroll into view, and keep completed work for explicit resume. Chinese stop
errors give the actual local action rather than a generic failure.

All **21 Swift verifier programs passed**, including a new preparation-recovery
fixture for loaded Guard, open browser, failed inventory, clean explicit retry,
single-use continuation, cancellation, environment switch, durable workflow
error display and inline Stop with unknown status. Existing product/private
setup tests now verify preflight before workflow-start. Static checks passed.
Runtime/bin/src and core preview.59 are unchanged. These are local controller
and package checks; a real target-Mac upgrade and authenticated usage were not
performed. No installed App, live session, account, Clash or system network
was changed by this task.

0.32.11 compilation, bundle verification (465 resources) and read-only DMG
verification passed. UI runtime preservation verified byte-identical core and
release identity against the 0.32.10 distribution. The installation disk has
only CC Care.app and Applications visible, its arrow/layout/signature verified
and zero root Markdown files.

## 2026-11-03 — desktop 0.33.0 proprietary license and purchase codes

New desktop-only licensing (`macos/License.swift`, `LicensePage.swift`) and the
operator tool `scripts/license-tool.cjs`. Core stays preview.59: the build with
`CAC_UI_RUNTIME_REFERENCE=/Applications/CC Care.app` (installed 0.32.11) reported
`uiOnly`, `coreBytesAndIdentityPreserved` and `codeSectionsMatch`; the reference
was untouched and nothing was installed. verify-mac-bundle passed for 0.33.0 and
now requires LICENSE, THIRD_PARTY_NOTICES (with the upstream cac MIT notice), the
GPL licenses and corresponding Mihomo/cccare-convert sources in the App.

- test/license-tool.test.cjs (4 tests): base32, issue/inspect/tamper, ledger,
  0600 files, repository-path refusal, activation leases. Passed.
- scripts/verify-license.swift (40 checks): Node-issued codes verified by the
  Swift verifier; tampered, truncated, revoked, other-key and other-major codes
  rejected; device leases, other device, grace and expiry; store permissions,
  restart, minor/major updates, removal; stubbed online activation; Controller
  gate blocks exactly the four Claude-opening commands while setup/check commands
  pass; command-sink fixtures stay unenforced. Passed.
- All 21 existing Swift verifiers compiled with the new sources and passed.
- npm test inside a live CC Care session: 495 pass / 144 fail. The unchanged HEAD
  in the same session: 490 / 145, identical failure set except one flaky terminal
  handoff test; failures are process-verification refusals from the session
  sandbox, not license changes. A clean shell run is still required.

Not verified: the license page was not opened in the real GUI, real purchase
flow, and online activation (no service exists; client tested with a stub only).

## Desktop 0.33.0 personal edition switch

- Sidebar beta badge removed; footer shows "版本 <version>" (plus "个人版").
- build-mac-app.sh `--edition personal` compiles `-D CCCARE_PERSONAL`; Info.plist
  gains CCCareEdition; package-mac-app.sh names personal DMGs `-personal-`;
  verify-mac-bundle requires and reports the edition.
- verify-license.swift: commercial build 42 checks passed; personal build checks
  (no store/service, unenforced launch, no license page) passed.
- Personal App built with CAC_UI_RUNTIME_REFERENCE=/Applications/CC Care.app
  (0.32.11): uiOnly, coreBytesAndIdentityPreserved, codeSectionsMatch,
  referenceUntouched; verify-mac-bundle passed with edition "personal".
- DMG not built: this session's network proxy refused the pinned dmgbuild
  download. Nothing was installed.

## Desktop 0.33.1 background account refresh

- Cause of the multi-second foreground refresh: refreshAfterForeground ran
  account-status as a foreground command (busy UI, statusRevision bump), so the
  scheduled live-status read was skipped or rejected and waited for the native
  `auth status` probe (up to 7 s) plus the next 3 s poll. Measured here:
  live-status 0.12–0.29 s, environments 0.19 s.
- Account refresh on foreground/open-account is now a detached read, at most
  every 10 minutes per environment (open-account forces it); the 刷新账号 button
  stays a visible foreground read. Results are dropped on environment change,
  running commands or a newer read; failures keep the previous display.
- verify-recovery-ui: foreground issues no command, keeps busy false and does
  not bump statusRevision; this check fails against the 0.33.0 Controller.
- Personal 0.33.1 built UI-only against installed 0.33.0 (uiOnly,
  coreBytesAndIdentityPreserved, codeSectionsMatch, referenceUntouched);
  verify-mac-bundle and verify-mac-dmg passed. Not installed; real GUI
  foreground timing not measured in this session.

## Desktop 0.33.2 PPPoE dial-up exit interface

- private-engine accepts `enN|pppN`; validate/plan/review/networkBinding share
  one pattern. New tests: ppp0 binding with and without a peer gateway, route
  mismatch (utun/en1), missing route, IPv6-only ppp, refused names (utun5,
  ppp, pppoe0, bridge0, ipsec0, en0x), en still requiring a gateway, and the
  interface list excluding 169.254-only en0, utun, bridge and pppoe.
- `node scripts/check.cjs` passed. Full `node --test` in a copy with a locally
  compiled process-identity helper and clean CAC_* / NODE_OPTIONS / fresh
  CAC_HOME: 643 tests, 605 pass, 36 fail, 2 skipped. Unmodified origin/main
  under the same conditions: 641 tests, 603 pass, the identical 36 failures.
  They come from this session running inside a guarded Claude (/bin/ps EPERM,
  nested sandbox denied, "Cannot verify running processes"), not this change.
- No App built or installed; no real PPPoE link available, so real dial-up,
  redial and mihomo interface-name binding on ppp are unverified.

## Desktop 0.33.3 reused PID hardening

- Reproduced on this Mac: the 0.33.2 helper (proc_pidinfo only) fails for
  logd_helper (kill EPERM) and launchd PID 1; the 0.33.3 sysctl fallback reads
  both start instants.
- browser.status checks the native start instant before /bin/ps evidence; the
  existing preparation-reuse test, which failed in this ps-denied session,
  passes. New test: reuse is stopped with failing evidence, same instant is not.
- reapBrowserRecords under acquire: new test covers reused (EPERM) and dead
  removal, and retention for launch.lock, live, unknown and non-native births;
  calling it without the lock throws.
- Related suites with a temporary compiled helper (removed afterwards): 31 pass,
  3 fail only from this session (nested sandbox_apply denied twice; the browser
  launcher test also fails on unchanged HEAD here). npm run check passed;
  verify-environment-ui, verify-recovery-ui, verify-license passed.

## Desktop 0.34.0 strict container mode (experimental)

- test/strict-container.test.cjs (7): workload/egress argument policy (internal
  network only, ALL capabilities dropped, uid 1000, exactly two mounts, safe
  environment), refusal of host networking/privileged/cap-add/docker.sock/extra
  mounts/credential and proxy variables, egress pinned to this Guard port,
  read-only status that never starts the runtime, lease order (environment →
  region → container → release), idle egress stop, foreign same-name network
  refused, strict terminal requests bypassing the Mac binary path, pinned
  Dockerfile checksum. desktop-terminal tests unchanged and passing.
- scripts/verify-strict-ui.swift: switch off by default and persisted; strict
  launch uses the ordinary environment switch check and license gate with
  purpose "strict"; image build and cleanup require confirmation.
- Real OrbStack 1.7.5 on this Mac: `strict-container.prepare()` built
  cccare-strict:1-2.1.314 in 982 s. `run()` in the active environment with
  `claude --version` (no Claude requests) acquired leases, created an internal
  network, started and afterwards stopped the egress container, and printed
  2.1.314. The spike branch carries the 12 leak checks and the real-Guard exit
  check. A temporary compiled process-identity helper was used and removed.
- desktop.test.cjs: 2 failures identical on unchanged HEAD in this sandboxed
  session. Not tested: Docker Desktop, real login inside the container,
  interactive Terminal.app session, environment deletion cleanup.

## Desktop 0.34.1 strict mode recovery

- Core preview.63, desktop 0.34.1. The targeted strict-container,
  desktop-terminal, environment-delete and environment-sessions suites: 55/55
  passed with normal macOS process inspection. The new tests cover async build
  completion/failure/cancellation, exact image receipt, runtime fallback,
  mount/argument refusal, project auth refusal, actual-container cleanup after
  Docker client loss, durable unknown/busy records, changed ownership refusal,
  and resumable permanent environment deletion of the Docker account store.
- All 23 Swift verification programs compiled and passed. The native window
  lifecycle verifier required a normal desktop execution context; its initial
  restricted-context run failed at activation-policy assertion, then passed
  without changing the source. Strict UI checks cover per-environment status,
  progress events, launch/license admission and explicit stop/delete wording.
- Full Node run: 666 tests, 637 passed, 27 failed, 2 skipped. The 27 failures
  are all in desktop-data-bridge/local-data-concurrency/local-data. A clean
  archive of unchanged HEAD ceb7546 ran those same suites: the exact same 27
  failed, no added or removed failures. Existing dedicated sessions trigger
  the local-data stop-before-change gate; no sessions were killed to make the
  suite green. The final full run includes the additional ownership, asynchronous
  desktop result and original-runtime binding checks.
- Real OrbStack, isolated CAC_HOME and uniquely named test environment; no real
  accounts or Claude/OAuth calls. Built cccare-strict:2-2.1.314 from the checked
  recipe. UID 1000 wrote both the temporary project and volume. en_US.UTF-8
  resolved as UTF-8 without libc/bash warnings; America/Los_Angeles gave
  PST/-0800 in January and PDT/-0700 in July. Direct TCP/UDP to local fixtures
  failed with no default route; explicit egress CONNECT reached the local fake
  Guard and got its intentional 403. No UDP fixture datagrams arrived.
- Real lifecycle: repaired a missing internal egress attachment; killed only
  the Docker attach client and verified actual workload removal. Separately
  SIGKILLed the temporary Mac launcher: Docker identity still made session
  inspection busy. Explicit stop removed orphan containers and kept a dummy
  login marker; cleanup verified network/volume removal. Actual permanent
  environment deletion included a second dummy volume and preserved the project.
  All test objects were cleaned. Sanitized evidence:
  evidence/desktop-0.34.1-strict-fixture.json.
- Not tested: Docker Desktop, real OAuth/chat/usage in strict mode, interactive
  Terminal.app behavior or installation/upgrade of the user's active App. No
  existing account, Clash choice, system network or active runtime was changed.
- The initial full proxy integration run was 29/35 passing. Six immediate-state
  assertions intermittently expected blocked after a first failed probe while
  Guard deliberately retained an unextended fresh permit. Unchanged HEAD
  reproduced three of the same failures in a six-case comparison; a single
  ShadowTLS retry also passed. Guard/net/config/private-engine/private-route
  bytes are identical to HEAD. The five protocol fixture scenarios now assert
  that a new tunnel on the dead route fails, a retained permit is not renewed,
  and the route becomes blocked by expiry. No production Guard policy changed.
- The next full integration run reached 33/35. The VLESS/WS scenario had loaded
  the old immediate-state assertion before the helper update; its targeted
  retry passed. HTTP two-hop also needed to drain a poll started before fixture
  shutdown, then force a new check; the final helper does so before checking
  retention/no-renewal, new-tunnel refusal and expiry. Its targeted retry passed.
  Thus all 35 distinct local scenarios have passed across the run and retries;
  this is not described as a single all-green full integration run.
- Final commercial App compiled from the complete final Swift snapshot using
  release whole-module optimization, then staged with exact changed backend
  bytes, locally re-signed and passed verify-mac-bundle. The staged real desktop
  strict-prepare entry returned built/imageReady=true and emitted progress
  against the temporary fixture context. DMG verification passed: only
  CC Care.app and Applications visible, arrow layout, zero loose Markdown files,
  and valid ad-hoc App signature. Package install/private snapshot/rollback
  smoke passed; real login and installed-target acceptance remain untested.

- Final admission regression: a native-only environment does not query or
  require an installed but stopped Docker. Legacy strict-terminal request
  evidence still requires runtime inspection, so old container data is not
  silently ignored. Included in the 55/55 targeted result; this last added case was not in the
  preceding 666-test full run.

## Online activation service (unreleased, no version bump)

- test/license-worker.test.cjs (8 tests) with node:sqlite as D1 stand-in: hashed
  storage, lease verifies with the activation public key and the license-tool
  parser, 2-device limit incl. 8 parallel activations, revoked/wrong-major/unknown
  codes, refresh/deactivate/forged lease, route and body checks. Passed with
  test/license-tool.test.cjs (12/12).
- scripts/verify-license.swift compiled with CommandLineTools swiftc and the
  Xcode macro plugin path: new offline-cutoff checks passed, all checks passed.
- Not verified: wrangler deploy, real D1/Workers runtime, workers.dev reachability
  from mainland China, Swift client against the real Worker, real purchase flow.

## Desktop 0.34.3 online activation preparation

- Feature branch 7f4f0d5 was integrated with main 26b7eec in an isolated worktree.
  No active App, Guard, Claude account, Clash choice or system network changed.
- Activation issuer/Worker tests: 14/14 passed (SQLite D1 stand-in). Added atomic
  same-installation retry/upsert and streamed byte-limit cases. Worker dry-build
  with Wrangler 4.158.0 passed. The 23 Swift verification programs passed with
  temporary stores and test keys; they are not cloud acceptance.
- Owner authorized free deployment. Created only cccare-license D1 database and
  configured workers.dev subdomain (retired before open-sourcing). Two remote tables verified, zero initial
  code/device rows. No plan upgrade or domain purchase was performed.
- Production keypair was checked locally without exposing or regenerating it.
  Automatic approval review refused private-key upload until the owner explicitly
  approves that external transfer. No production Secret was uploaded and no
  Worker version was published. Actual cloud activation remains pending.
- Candidate commercial App contains public activation endpoint/key and issuance
  cutoff, while preserving the previous reviewed runtime identity (preview.63).
  Release source snapshot was checked unchanged during compilation. A first
  build interrupted by an in-flight text edit was discarded, not shipped.
- Source archive includes Worker source, but tests confirm it excludes local
  Wrangler state, dev-vars, env files and design prototypes. No real private
  key, code batch or lease is part of the archive.
- Candidate App passed ad-hoc signature and runtime-manifest verification; the
  UI-only preservation check confirmed unchanged Guard/runtime identity. The
  0.34.3 commercial candidate DMG passed Finder layout/signature checks with only
  App and Applications visible. It is prepared for final cloud acceptance, not
  an installed or production-activated release.

## Desktop 0.34.3 real cloud activation acceptance

- After explicit owner authorization, uploaded only the existing activation key
  as Cloudflare secret_text ACTIVATION_KEY and published a test cccare-license version
  at the configured workers.dev address (retired before open-sourcing).
  The private upload JSON was 0600 in a 0700 temporary directory, deleted in
  finally; no private key or token was printed, committed or packaged.
- Real Worker + D1 tests with temporary codes/random installation IDs passed:
  two installs accepted, third refused, four concurrent same-install retries
  accepted, wrong major refused, refresh signature verified, tampered lease
  refused, deactivation freed a slot, removed device refresh refused, and
  revocation refused both activation and renewal. Separately raced five distinct
  installations against an empty code: exactly two accepted and three refused;
  oversized UTF-8 body rejected with 413.
- Actual Swift HTTPLicenseActivationService/URLSession and Licensing, compiled
  with production public config, activated a temporary cloud code, verified and
  stored its signed lease with 0600, reloaded it through a fresh client, then
  deactivated/removed it. Only a temporary license store was used; the user's
  standard license and install ID were untouched.
- Deleted only the two generated cloud fixture IDs and their device records,
  verified zero remaining fixture rows, and deleted the local plaintext test
  codes. A test-harness parsing issue with Wrangler file-import progress was
  corrected to use JSON command execution; earlier fixture rows were cleaned
  before rerunning. It was not a Worker activation failure.
- Final service/issuer tests 14/14. Previous 23 Swift UI verification programs
  passed; final license-page wording update was additionally compiled and the
  entire license verifier passed (offline legacy cutoff, purchase/activation
  keys, grace, stores, launch gate). The page now shows CCARE input, online
  activation/renewal semantics and lease date, rather than an all-offline claim.
- No paid-plan upgrade/domain purchase, real Claude request, active protection
  modification, or installed-App replacement. Cloud tests demonstrate this
  Mac's current network path; Mainland China access without proxy, a second
  physical Mac, and payment/card-platform fulfillment remain untested.
- Final 0.34.3 commercial DMG rebuilt with the corrected license page passed
  bundle verification and disk-image verification (App + Applications, arrow
  layout, zero root Markdown files, ad-hoc signature). Final executable source
  snapshot stayed unchanged throughout compilation; core/Guard/engine identity
  remains byte-preserved against the previous reviewed App. Not installed.

## Desktop 0.34.4 / core preview.64 subscription client identity

- Core preview.64, desktop 0.34.4. A user's real subscription answered
  `Clash/CCCare` with `proxies: []` and `clash.meta`, `mihomo.party` or
  `clash-verge` agents with 45 AnyTLS nodes. After the change the production
  download, parse and inventory path returned 45 supported nodes (not stored).
- New test: a local server answers by User-Agent; old code fails, new code passes.
  Nine other tests in test/subscriptions.test.cjs fail identically before and
  after this change in this environment ("cannot verify the environment
  operation process"); they are not counted as passes.
- Not tested: other providers, real node connectivity, Claude or OAuth.

### Main merge verification — 2026-11-09

The subscription repair was merged with the online-activation work as 0.34.4
(core preview.64). Kept the main source archive exclusions for Wrangler state
and private environment files. Syntax checks and 47 subscription, conversion
and node-policy tests passed, with no failures or skips. Tests used temporary
data and local servers only; no real subscription, Claude/OAuth, installed App
or running environment was accessed or changed as part of this merge.

## Desktop 0.35.0 environment exposure checks

- test/strict-container.test.cjs (+4): self-test workload has no mounts and only
  the fixed command; the policy refuses other commands and a normal launch cannot
  use it; parser keeps fixed names only and flags incomplete output; stored result
  applies only to the producing image; failures, truncated output and timeouts are
  never a pass; every created object is removed. 21 pass.
- Real OrbStack 1.7.5 on this Mac (strict image 2-2.1.314, current environment):
  the strict workload passed all 10 isolation checks and Guard answered the
  literal-IP CONNECT; the same script on the default bridge network failed 6
  (default route, direct TCP IP/DNS, UDP, system DNS, host name), so it detects
  leaks. No Claude traffic; temporary objects removed.
- test/exit-profile.test.cjs (4): acknowledgement required; nothing sent when the
  route is not verified; ISP labelled as category, exit IP not stored; hosting,
  unknown type, address mismatch, lookup failure; state change during the lookup
  stores nothing. Not run against the real ipinfo.io/PeeringDB services.
- test/browser-region.test.cjs (+1): fixed font names only, three states, bad
  values refused, schema 2 pages unknown. The page script parses; the font probe
  was not run in a real Firefox.
- scripts/verify-exposure-ui.swift and verify-strict-ui.swift: self-test states
  (never block opening), exit profile wording and invalidation on environment change.

## 2026-11-09 — desktop 0.34.5 Claude Code 2.1.321 (preview.65)

- Official 2.1.321 VSIX: archive, tree, four key files, manifest and native
  binary pinned; native hash equals the official release manifest checksum;
  Anthropic code signature (Team Q6L2SF6YDW). Hash method reproduced the
  existing 2.1.314 pins exactly.
- Static comparison with 2.1.314: no manifest contribution change; two new
  pass-through VSCode APIs; webview sensitive API counts unchanged; Keychain
  naming module identical after identifier normalization; no new settings
  files or local settings sources; spawn APIs covered by existing hooks.
  85 new environment variables, four auth/config selectors now stripped.
- Unit tests in the sandboxed session: the 150 failures seen there also occur
  on unchanged main; the three new pin-dependent failures were fixed.
- Not run: native privacy verify, extension contract, browser handoff, account
  namespace, roundtrip, real VSCode panel, full unsandboxed regression.
- Personal edition App built with Command Line Tools and the installed 0.33.1
  App's Node 22.22.0; verify-mac-bundle and verify-mac-dmg passed.
  CC-Care-0.34.5-personal-macOS-arm64.dmg sha256
  f1d9baa928b76067bafd93b3fce152c4b6eda7fee04e34f5b333798da5da2084.
  Not installed; no environment was switched, prepared or deployed.

## 2026-11-09 — desktop 0.35.2 in-app release review and FileHistory links (preview.66)

- Root cause of "会话或缓存资料是链接或归属异常": Claude Code 2.1.314/2.1.321
  FileHistory migrates backups into a resumed session with fs.link (copy only on
  failure). The launch audit refused any nlink > 1. Launch audit, local-data
  traversal (backup/export/migration/cleaning) and deletion inventory now accept a
  multi-name file only when all its names are inside the traversed tree.
  Tests: resumed-session links pass; three names pass; a name outside, in an
  unwalked directory, or on history.jsonl refuses; deletion refuses an outside
  name before deleting. Backup/restore round trip of links is covered but could
  not run in the sandboxed session (process check, same as the other baseline
  local-data failures).
- In-app review (program-review.cjs): 11 unit tests cover record loading rules,
  candidate scoping, every refusal class of the comparison, auto-strip, the full
  flow with fake verifiers, signature/manifest mismatch and failing verifier.
- Real comparison 2.1.314 -> 2.1.321 reproduced the manual review (all pass; the
  first coarse process-token rule flagged Bun help text and was replaced by call
  shapes). Real review of the new official 2.1.322 (temp CAC_HOME, seeded verified
  2.1.321 baseline): signature, release manifest and all seven comparisons passed;
  native privacy verifier failed only because this session cannot nest sandboxes.
  Candidate pins let auditSource, browser handoff and account versions accept the
  real 2.1.322 tree only with CAC_PROGRAM_REVIEW_CANDIDATE set.
- Not run here: the six dynamic verifiers inside the App, a real approved review,
  real VSCode panel test, unsandboxed full regression.

## 2026-11-10 — CI hard-link regression and complete in-app review checks

- GitHub CI run 42756284120 on 1bbc36a: 703 tests, 699 passed, 1 failed,
  3 skipped. The sole failure was the old local-data test expecting two hard-link
  names inside the same selected cache to be refused. It now places the second
  name outside that cache and retains the refusal assertion. Existing internal
  FileHistory traversal/backup/restore tests remain intact.
- In-app review now invokes the paired version roundtrip before the real panel
  verifier and explicitly supplies the candidate version (candidates must never
  become the recommended baseline). The roundtrip script is included in App
  resources and required by bundle verification. Everything uses temporary
  environments; the verifier does not start Guard or use real accounts.
- Catalog approvals require all nine provenance/static and seven dynamic check
  IDs, without duplicates. Static-only candidate records remain available only
  to explicitly named verifier processes. Partial/old approvals are ignored.
- Local Node 22 targeted auth-policy/program-review suite: 28 passed, 0 failed,
  0 skipped; includes roundtrip dispatch, failure before publication, incomplete
  approvals and candidate isolation. `scripts/check.cjs` passed. The dynamic
  verifier processes in these flow tests are fixtures, not real GUI acceptance.
- Real version roundtrip, App build/bundle verification, real VSCode panel,
  OAuth and target-Mac acceptance were not run for this patch. The previous
  local-data test attempt was blocked by the existing running-Claude check;
  that gate and running sessions were not changed to obtain a pass.

## Desktop 0.36.2 / core preview.70 — responsive data and storage

- Data inventory now uses a display-only metadata walk with no content reads; it exposes no mutation digest. The original content hashing, hard-link ownership proof, preview/apply fingerprint and stopped-session gates remain. The new test intercepts file opens: inventory/measurement opens no payload, while a mutation tree still does.
- The native controller runs data summary/inventory, storage scan/preview and recovery history in separate cancellable read tasks. They never set global busy. Runtime preparation is shared; results bind a read ticket, environment and status revision. Foreground commands cancel reads. Counters contain counts only, never file names or contents.
- Backup records can appear before directory sizes. Existing reports remain during refresh. The unified overview shares directory metadata between normal and extra eligibility checks within that one scan only. Preview/apply still rescan independently.
- Native Swift source fixture passes preserved selection, invalidation, mixed-state shortcuts, cancellation/ticket/environment/revision admission, cache independence and preview contracts. This is a production-source controller fixture, not manual GUI acceptance or real-account acceptance.
- Storage/local-data/concurrency focused run: 71/71 passed (`/private/tmp/cccare-responsive-tests-final.log`). Metadata no-read test separately passed. `npm run check` passed.
- Correct full test scope (`test/*.test.cjs`, Node 22, serial, 60 s per test): 735 total, 727 passed, 6 failed, 2 skipped. All six failures were existing stopped-session rejections in local-data backup purge tests (`Close Claude, the CAC VSCode window and the login Firefox before changing local data`). No running user sessions were closed and no gate weakened. This run is not an all-pass result. An earlier bare `node --test` also selected integration scenario helpers without their required runner; it is not acceptance evidence.
- Packaged isolated install, private runtime, removed-source launch/rollback and login-browser configuration/rollback passed. No real browser launched by this package test.
- Personal build only. No installed App replacement, user-file cleanup, live Guard changes, network changes or authenticated Claude tests.
- Final personal App build succeeded outside the restricted graphical-services sandbox after `iconutil` rejected the sandboxed icon set. Native components and outer bundle signed ad hoc in the prescribed order; final bundle verifier passed. DMG verification passed for 0.36.2, Applications shortcut, Finder layout and App signature. Artifacts: `dist/CC Care.app` and `dist/CC-Care-0.36.2-personal-macOS-arm64.dmg` with SHA256 verification. Installed `/Applications/CC Care.app` was not replaced.

## Desktop 0.36.4 / core preview.71 — practical container compatibility and simpler confirmation

- Existing OrbStack and Docker Desktop integration remains CLI-only. Discovery now covers user-local CLI locations and falls through a stale first installation to a working CLI; credential-helper PATH covers both vendors. Only the two supported contexts are selected. Inherited Docker host/context overrides are not passed. New environments prefer the current supported context; existing environment records continue to pin their original runtime and login volume. No `docker context use`, runtime startup, migration, version allowlist or new mandatory self-test was added.
- Runtime engine version is display-only. Image recipe, image version and fixed Claude binary remain unchanged. Image receipts, non-root/internal-network/egress contract, leases and ownership checks remain intact. Docker Desktop's runtime name no longer carries the confusing unverified suffix; this is not a claim of new real-provider, isolation or OAuth acceptance.
- Strict suite: 25/25 passed, including separate OrbStack/Desktop lifecycle fixtures, unknown future engine version, preferred current runtime, retained binding, stale CLI fallback and foreign-context exclusion. Combined strict/environment-delete backend suite: 36/36 passed. Production Swift strict and workbench fixtures passed.
- Workbench displays the dashboard's inspected plugin version instead of replacing it with a generic ready label; cached downloads/recommendations are not presented as the active plugin.
- Environment deletion still previews exact scope and consequences. The only final confirmation is the red button; no label typing or second dialog. It submits the preview's target/id/label. Backend freshness, active-session, ownership and content-change checks are unchanged. The production Swift environment fixture passed, including busy/no-preview refusal, exact payload and clearing only the deleted environment's state. All fixtures use empty command sinks and temporary state; no user environment was deleted.
- Full correct test scope: 739 tests, 730 passed, 7 failed, 2 skipped. All seven failures were existing local-data stopped-session refusals (`Close Claude, the CAC VSCode window and the login Firefox before changing local data`). No user session was closed or safety check weakened. This is not an all-green full-suite result.
- `npm run check` and isolated package install/private-runtime/removed-source launch and rollback checks passed. Local read-only discovery found both Apps installed but no connected runtime; no runtime was started, no real strict container/network/OAuth/chat acceptance was performed.
- Personal build only; installed App, active Guard, user accounts and network settings remain untouched.
- The affected local-data file rerun independently passed 33/33, retaining the initial full-suite failures above as evidence. Final personal App, ad-hoc signature/resource verifier, DMG mount/layout/Applications shortcut verifier and SHA256 check passed. Deliverable: `dist/CC-Care-0.36.4-personal-macOS-arm64.dmg`.


## Repository root organization — 2026-11-12

Root tracked files reduced from 32 to 16. Protection/deployment/verification documents now live under docs/, public templates under examples/, and old upstream Docker experiments under legacy/docker-tests/. The unused upstream installer was removed because it downloads a separate upstream project rather than CC Care. Existing managed entries, legacy build inputs, third-party notices and historical failure/acceptance evidence were retained.

Documentation links in the root README, documentation index and relocated guides were checked. npm runtime/template checks passed. An isolated internal package includes the relocated examples and guides; its install, private runtime, removed-source launch and rollback smoke checks passed. The legacy build was reproduced in a temporary directory and both committed outputs matched byte-for-byte; retained shell scripts passed bash syntax checks. Runtime, CLI entrypoints and CI workflows were unchanged. Existing dist artifacts, local reports, user profiles and active networking were untouched. This repository-only organization does not claim new runtime, real TUN or OAuth acceptance.

## Desktop 0.36.5 / core preview.72 — commercial distribution boundary

- Desktop staging now uses an explicit file list. Only the required legacy fingerprint hook is retained under src; development help, other legacy shell sources, dev dependency metadata and build-only packages do not enter the App. The helper C source remains because the existing privacy hash contract explicitly includes it. Runtime paths, ownership, controller sandbox, snapshot identity, signed helper and preparation/deployment gates are not weakened.
- 106 first-party JavaScript files are minified and local identifiers rewritten deterministically using pinned build-time Terser/Acorn. No source maps or runtime decryption/anti-analysis machinery. Public module exports, function/class names and default-parameter references are preserved. This is recoverable JavaScript, not native compilation or an unbreakable anti-piracy claim. Vendor engine bytes/names/provenance and GPL corresponding sources use the existing copy/signing flow, not this transform.
- Build recipe and source inputs bind the staged inventory. Publishing checks reject personal editions, missing/stale records, changed protected code/data, extra source files, private signing material, maps and build-only node modules. Checked that the preserved personal App is rejected by the commercial release command.
- New staging regression passed deterministic output, default-parameter scope, edition rejection, tamper/private-file rejection, required file retention and clean-home CLI/storage/extension-status behavior. Initial final-bundle validation caught an installer default-parameter scope error introduced by mangling; it was fixed, recorded in the regression and rebuilt. That failed intermediate bundle was not packaged for delivery.
- Final protected-code semantic suite: 122/122 passed, covering privacy, webview VM bootstrap, extension contract, extension acquisition, strict lifecycle, version management and generated network policy. These tests execute staged minified modules, not merely repository originals.
- Final full repository suite: 740 total, 710 passed, 28 failed, 2 skipped. Every failure was the existing stopped-session rejection (`Close Claude, the CAC VSCode window and the login Firefox before changing local data`). The affected-file retry was 44 total, 16 passed and 28 refused for the same reason. No user process was closed and no stopped-session rule was weakened. Full suite is not all green. The earlier run also contained the now-fixed new regression failure and is not final acceptance.
- The final packaged minified verifiers passed actual official Claude 2.1.321 native deny-network --help/preload checks, both deployed CLI/VSCode-wrapper help entries, the native controller sandbox, the vendor extension contract and A/B/A native auth namespace fixtures. Account tests use a recording Keychain fixture with the actual Keychain CLI denied. No account data, login, prompt or real panel acceptance was inferred.
- Final commercial App built and passed ad-hoc signature/resource/core checks. DMG commercial gate, mounting, Applications shortcut, Finder layout, App signature and SHA256 verification passed. Installed App, user profiles, existing Guard and networking were not changed. Prior personal artifact is retained under dist/archive and existing DMGs remain.

### 0.36.5 shared personal/commercial distribution follow-up

Both editions already use the same staging/protection implementation. Added an actual personal staging run and byte-for-byte comparison of all 106 protected JavaScript files against commercial output; the parity regression passed. Packaging now invokes a shared App/edition/content verifier for both editions, including development-help exclusion; the commercial verifier is a thin wrapper adding the commercial-only requirement. No separate personal code path or new protection-core version is introduced. `npm run check` passed. Existing protected semantic/native evidence above applies to the identical runtime code; this follow-up does not claim new login or real-account acceptance.
The final 0.36.5 personal App passed the same signed-bundle/runtime validation as commercial. It passed the common distribution verifier and was rejected by the commercial-only verifier. Personal DMG mount/layout/signature and SHA256 checks passed. The commercial App/DMG are retained separately; the installed App and active user environment were not modified.
