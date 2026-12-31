'use strict';
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { controller, closeControllerPool, tunnel, probe } = require('./net.cjs');
const { envDir, fingerprint, writeJSON } = require('./config.cjs');

function resolveRoute(c, proxies, providers) {
  if(c.nodeProvider)return require('./provider-nodes.cjs').resolve(c,proxies,providers);
  const route = []; let current = c.routeRoot || c.expectedNode;
  while (true) {
    if (route.includes(current) || route.length > 16) throw Error('Cyclic or excessive route');
    const p = proxies[current]; if (!p) throw Error('Expected route is missing');
    route.push(current);
    if (p.all) {
      if (p.type !== 'Selector' || !p.now || !p.all.includes(p.now)) throw Error('Only an explicit Selector route is supported');
      current = p.now;
    } else { if (/^(direct|reject|pass|compatible)$/i.test(p.type || '')) throw Error('Direct or rejecting routes are not protected proxy nodes'); break; }
  }
  if (current !== c.expectedNode) throw Error('Selected node differs from expected node');
  return route;
}
async function routeSnapshot(c) {
  c = require('./transit-runtime.cjs').pin(c);
  let verifiedEndpoint, verifiedExpected, controlHeaders;
  if (c.engine) {
    const pe = require('./private-engine.cjs');
    const inspected = await pe.inspectAsync(c);
    verifiedEndpoint = c.controller;
    verifiedExpected = inspected.expected;
    controlHeaders = require('./engine-access.cjs').controlHeaders(c);
  } else {
    verifiedEndpoint = require('./proxy-clients.cjs').endpoint(c);
  }
  const ctlOpts = { endpoint: verifiedEndpoint, controlHeaders };
  const [configs, data, provData] = await Promise.all([
    controller(c, '/configs', c.timeoutMs, ctlOpts),
    controller(c, '/proxies', c.timeoutMs, ctlOpts),
    c.nodeProvider ? controller(c, '/providers/proxies', c.timeoutMs, ctlOpts) : Promise.resolve(null)
  ]);
  if (String(configs.mode).toLowerCase() !== 'rule') throw Error('Clash must be in Rule mode');
  if (c.requireTun && configs.tun?.enable !== true) throw Error('TUN is not enabled');
  require('./network-policy.cjs').enforcePolicy(c, configs);
  require('./proxy-clients.cjs').enforce(c, configs, verifiedExpected ? { verifiedExpected } : {});
  const providers = provData?.providers;
  const transitInfo = c.engine?.transit ? require('./private-route.cjs').verifyInventory(c, data.proxies || {}, providers) : null;
  const route = resolveRoute(c, data.proxies || {}, providers);
  if (transitInfo) Object.defineProperty(route, 'transitInfo', { value: transitInfo, enumerable: false });
  return route;
}
const POLL_STEPS_MS = [5, 8, 12, 20, 30, 40];
const RECHECK_BACKOFF_MS = Object.freeze([2000, 3000, 5000, 10000, 15000, 20000, 30000]);
const DEMAND_WAKEUP_MIN_GAP_MS = 5000;
async function inspectConnection(c, socket, route, deps = {}) {
  // The source port ties this observation to this exact CONNECT, not unrelated traffic.
  const deadline = Date.now() + c.timeoutMs;
  const expectedInbound = deps.expectedInbound || `cac-${c.name}`;
  const ctlOpts = deps.endpoint ? { endpoint: deps.endpoint, controlHeaders: deps.controlHeaders } : undefined;
  let step = 0;
  while (Date.now() < deadline) {
    if (socket.destroyed) throw Object.assign(Error('Upstream closed before connection observation'), { code: 'CC_CONNECTION_CLOSED' });
    let data;
    try {
      const remaining = Math.max(1, deadline - Date.now());
      data = deps.controller
        ? await deps.controller(c, '/connections', remaining)
        : await controller(c, '/connections', remaining, ctlOpts);
    } catch (error) {
      // The final poll can consume the remaining observation budget. It is
      // still missing evidence for this request, not a proven route change.
      if (error?.code === 'CC_CONTROLLER_TIMEOUT' && Date.now() >= deadline) break;
      throw error;
    }
    if (socket.destroyed) throw Object.assign(Error('Upstream closed before connection observation'), { code: 'CC_CONNECTION_CLOSED' });
    const connection = data.connections?.find(x => Number(x.metadata?.sourcePort) === socket.localPort && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(x.metadata?.sourceIP));
    if (connection) {
      const actual = connection.chains;
      const chainOk = deps.transitPoolDev
        ? Boolean(require('./private-route.cjs').matchesPoolChain(c, actual))
        : (Array.isArray(actual) && JSON.stringify([...actual].sort()) === JSON.stringify([...route].sort()));
      if (!chainOk) throw Object.assign(Error('Observed connection chain does not match the configured route'), { code: 'CC_ROUTE_CHAIN_MISMATCH' });
      if (c.proxyClientBinding && !connection.metadata?.inboundName) throw Error('Controller did not identify the protected client inlet');
      if (connection.metadata?.inboundName && connection.metadata.inboundName !== expectedInbound) throw Object.assign(Error('Observed connection used the wrong inbound'), { code: 'CC_ROUTE_INLET_MISMATCH' });
      if (c.engine?.transit && !deps.skipInnerVerify) {
        const evidence = require('./private-route.cjs').verifyConnection(c, data.connections, route.transitInfo?.activeTransit);
        deps.onTransit?.(evidence.activeTransit);
      }
      return connection.id;
    }
    const waitMs = POLL_STEPS_MS[Math.min(step++, POLL_STEPS_MS.length - 1)];
    await new Promise(resolve => setTimeout(resolve, Math.min(waitMs, Math.max(1, deadline - Date.now()))));
  }
  throw Object.assign(Error('Controller did not expose the actual connection; refusing unverifiable route'), { code: 'CC_CONNECTION_UNOBSERVED' });
}
function authority(value) {
  const u = new URL(`http://${value}`);
  const port = Number(u.port) || 80;
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash || !port || port > 65535) throw Error('Invalid CONNECT authority');
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port };
}
async function startGuard(c, deps = {}) {
  if (c.mode !== 'guarded') throw Error('Guard requires a guarded profile');
  const snapshot = deps.snapshot || routeSnapshot;
  const inspect = deps.inspect || inspectConnection;
  const exitProbe = deps.probe || probe;
  const dial = deps.tunnel || tunnel;
  const clock = deps.now || Date.now;
  const transitRuntime = require('./transit-runtime.cjs');
  let transport = transitRuntime.pin(c);
  const readBinding = deps.networkBinding || (() => require('./private-engine.cjs').networkBinding(transport));
  const network = c.engine ? require('./network-observation.cjs').create(c,{now:clock,readBinding,maxGapMs:Math.min(c.ttlMs,Math.max(2000,c.intervalMs))}) : null;
  const pool = require('./private-route.cjs').isPool(c.engine?.transit);
  // The Personal core deliberately denies group health/selection endpoints.
  // Its reviewed members still fail over via the group's built-in checks.
  const poolController = pool && !require('./engine-access.cjs').enabled(c);
  let checkingPool = null, poolJob = null, transition = null, cancelTrial = null, readySequence = 0;
  let checkedPoolSinceReady = false, poolDelays = null, nextPoolUpdateAt = 0, nextPoolDownloadAt = 0, recoveredExit = null;
  const triedPoolMembers = new Set();
  const isContainer=(()=>{try{return require('./strict-container.cjs').backend(c.name)==='container';}catch{return false;}})();
  const monitor=deps.monitor||((c.privacy?.mode==='verified'||isContainer)&&deps.persist!==false?require('./protection-monitor.cjs').create(c,{now:clock}):null);
  const pairs = new Set(); const sockets = new Set();
  const state = { schema: 1, name: c.name, configHash: fingerprint(c), state: 'starting', checkedAt: null, expiresAt: 0, reason: 'Awaiting validation', pid: process.pid, coverage: 'managed-http-connect-only' };
  state.networkPolicy = { dnsMode: c.engine?'private-fixed-isp':c.networkPolicy?.dns.mode || 'not-configured', ipv6: c.engine?'private-core-disabled':c.networkPolicy?.ipv6 || 'unverified', dnsPathVerified: false, systemIPv6Verified: false };
  const backoffSteps = Array.isArray(deps.recheckBackoffMs) && deps.recheckBackoffMs.length ? deps.recheckBackoffMs : RECHECK_BACKOFF_MS;
  const demandWakeupMinGapMs = Number.isFinite(deps.demandWakeupMinGapMs) && deps.demandWakeupMinGapMs >= 0 ? deps.demandWakeupMinGapMs : DEMAND_WAKEUP_MIN_GAP_MS;
  let stopped = false; let busy = null; let generation = 0;
  let recoveryTimer = null, recheckRequested = false, pendingDelayMs = null, pendingWaitReason = null;
  let consecutiveFailures = 0, nextRecheckAt = null, waitReason = null;
  let lastCheckEndedAt = 0, lastDemandWakeupAt = 0;
  const backoffDelayMs = attempt => backoffSteps[Math.min(Math.max(0, attempt - 1), backoffSteps.length - 1)];
  // In-flight coalescing for burst CONNECT route snapshots: concurrent requests
  // arriving within the same epoch share one live controller snapshot instead of
  // fanning out redundant /configs, /proxies and inspect() calls.
  let inFlightSnapshot = null;
  function coalescedSnapshot() {
    if (inFlightSnapshot && inFlightSnapshot.epoch === generation) return inFlightSnapshot.promise;
    const snapEpoch = generation;
    const promise = Promise.resolve().then(() => snapshot(transport)).finally(() => {
      if (inFlightSnapshot?.promise === promise) inFlightSnapshot = null;
    });
    inFlightSnapshot = { epoch: snapEpoch, promise };
    return promise;
  }
  // A controller or TLS operation must never be allowed to occupy the
  // periodic checker forever.  The individual network operations have their
  // own deadlines, while this outer budget protects the recovery loop from a
  // connection that never reaches the operation-level timeout callback.
  const validationBudget = Math.min(30000, Math.max(1000, c.timeoutMs * 6, c.intervalMs * 2));
  function bounded(task, code = 'CC_GUARD_VALIDATION_TIMEOUT', signal) {
    let timer, abort;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(Error('Guard validation timed out'), { code })), validationBudget);
      abort = () => reject(Error('Transit refresh cancelled'));
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
    return Promise.race([Promise.resolve().then(() => { if (signal?.aborted) throw Error('Transit refresh cancelled'); return task(); }), timeout]).finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    });
  }
  state.recovery={phase:'checking',reasonCode:'initial-check',changedAt:new Date(clock()).toISOString(),nextAttemptAt:null,nextRecheckAt:null,waitReason:null,attempt:0,history:[]};
  state.nextRecheckAt=null;state.waitReason=null;
  function clearBackoff(){
    consecutiveFailures=0;nextRecheckAt=null;waitReason=null;pendingDelayMs=null;pendingWaitReason=null;lastDemandWakeupAt=0;
    state.nextRecheckAt=null;state.waitReason=null;
    state.recovery.nextRecheckAt=null;state.recovery.waitReason=null;state.recovery.attempt=0;
  }
  function wakeOnDemand(){
    if(stopped||busy||transition)return false;
    if(state.state!=='blocked'||state.recovery.phase!=='retrying')return false;
    const now=clock();
    if(nextRecheckAt&&nextRecheckAt<=now+100)return false;
    if(lastCheckEndedAt&&now-lastCheckEndedAt<demandWakeupMinGapMs)return false;
    if(lastDemandWakeupAt&&now-lastDemandWakeupAt<demandWakeupMinGapMs)return false;
    lastDemandWakeupAt=now;
    requestRecheck(50,'client-request-wakeup');
    publish();
    return true;
  }
  function recovery(phase,reasonCode,delayMs=null,reasonText=null){
    const r=state.recovery;
    if(r.phase!==phase||r.reasonCode!==reasonCode){
      r.phase=phase;r.reasonCode=reasonCode;r.changedAt=new Date(clock()).toISOString();
      r.history.push({at:r.changedAt,phase,reasonCode});if(r.history.length>12)r.history.shift();
    }
    if(phase==='ready'||phase==='blocked'||phase==='stopped'){
      r.nextAttemptAt=null;r.nextRecheckAt=null;r.waitReason=null;
      nextRecheckAt=null;waitReason=null;state.nextRecheckAt=null;state.waitReason=null;
      if(phase==='ready')r.attempt=0;
    }else{
      const step=Number.isFinite(delayMs)&&delayMs>0?delayMs:c.intervalMs;
      nextRecheckAt=clock()+step;waitReason=reasonText||reasonCode;
      r.nextAttemptAt=nextRecheckAt;r.nextRecheckAt=nextRecheckAt;r.waitReason=waitReason;
      state.nextRecheckAt=nextRecheckAt;state.waitReason=waitReason;
    }
  }
  function requestRecheck(delayMs=Math.min(1000,c.intervalMs),reason=null){
    recheckRequested=true;pendingDelayMs=delayMs;pendingWaitReason=reason;
    if(stopped||busy)return;
    if(recoveryTimer){clearTimeout(recoveryTimer);recoveryTimer=null;}
    const target=clock()+delayMs;
    nextRecheckAt=target;waitReason=reason||state.recovery.waitReason||state.recovery.reasonCode;
    state.nextRecheckAt=target;state.waitReason=waitReason;
    state.recovery.nextAttemptAt=target;state.recovery.nextRecheckAt=target;state.recovery.waitReason=waitReason;
    recoveryTimer=setTimeout(()=>{
      recoveryTimer=null;if(stopped)return;
      recheckRequested=false;pendingDelayMs=null;pendingWaitReason=null;
      nextRecheckAt=null;waitReason=null;state.nextRecheckAt=null;state.waitReason=null;
      state.recovery.nextRecheckAt=null;state.recovery.waitReason=null;
      void check();
    },delayMs);
  }
  function failureState(reason){
    if(reason==='Guard stopped')return ['stopped','explicit-stop'];
    if(reason==='Refreshing transit pool'||reason==='Transit changed; verifying fixed exit')return ['rechecking','transit-refresh'];
    if(state.protectionObservation?.state==='blocked')return ['blocked','protection-failure'];
    if(state.protectionObservation?.state==='rechecking'||/休眠|检查中断/.test(reason))return ['rechecking','observation-gap'];
    if(/Wrong exit country/.test(reason))return ['blocked','wrong-country'];
    if(/mainland China CIDR/i.test(reason))return ['blocked','mainland-exit'];
    if(/static IP lock|Exit IP lock|Exit IP changed/i.test(reason))return ['blocked','exit-ip-drift'];
    if(/active region|timezone|region binding/i.test(reason))return ['blocked','region-change'];
    if(/Profile changed|identity|mismatch|changed during validation|Connection validation failed/.test(reason))return ['blocked','route-or-integrity'];
    if(['source-expired','source-unavailable','node-changed'].includes(state.networkObservation?.kind))return ['blocked','node-verification'];
    if(state.networkObservation?.kind==='interface-unavailable')return ['waiting-network','network-unavailable'];
    if(state.networkObservation?.kind==='network-changed')return ['rechecking','network-changed'];
    if(reason==='Validation expired')return ['rechecking','route-expired'];
    return ['retrying','connection-check'];
  }
  const statusFile = path.join(envDir(c.name), 'guard-status.json');
  function publish() {
    if (deps.persist === false) return;
    try { writeJSON(statusFile, state); } catch {
      generation++; state.state = 'blocked'; state.expiresAt = 0; state.reason = 'Cannot persist Guard state';
      if(network)state.networkObservation=network.reject();
      for (const p of pairs) { p.client.destroy(); p.upstream?.destroy(); }
      pairs.clear();
    }
  }
  function block(reason) {
    generation++; state.state = 'blocked'; state.expiresAt = 0; state.reason = reason;
    if(network)state.networkObservation=network.reject();
    const [phase, reasonCode] = failureState(reason);
    let delayMs = null, wReason = reasonCode;
    if (phase === 'retrying') {
      consecutiveFailures++;
      state.recovery.attempt = consecutiveFailures;
      delayMs = backoffDelayMs(consecutiveFailures);
      wReason = state.nodeDiagnosis?.code || state.lastValidationFailure?.reasonCode || reasonCode;
    } else if (phase === 'blocked' || phase === 'stopped') {
      if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
      recheckRequested = false; pendingDelayMs = null; pendingWaitReason = null;
    } else if (phase === 'rechecking' || phase === 'waiting-network') {
      consecutiveFailures = 0;
      state.recovery.attempt = 0;
      delayMs = Math.min(1000, c.intervalMs);
    }
    recovery(phase, reasonCode, delayMs, wReason);
    for (const p of pairs) if (p.protected) { p.client.destroy(); p.upstream?.destroy(); pairs.delete(p); }
    publish();
    // A transient failure is a recovery state, not a request for the user to
    // bring CC Care to the foreground.  Retry automatically with backoff while
    // retaining the fixed node and all integrity checks.  Hard failures remain blocked.
    if (!stopped && !['blocked', 'stopped', 'waiting-network'].includes(state.recovery.phase)) {
      requestRecheck(delayMs ?? Math.min(1000, c.intervalMs), wReason);
    }
  }
  const ready = () => !stopped && !transition && state.state === 'ready' && clock() < state.expiresAt;
  function assertRuntime() {
    if (!pool || deps.persist === false) return;
    try { if (transitRuntime.unchanged(transport)) return; } catch {}
    throw Error('Profile changed: transit revision');
  }
  function verifySocket(profile, socket, route, onTransit) {
    const control = deps.inspect || !profile.engine ? {} : {
      endpoint: profile.controller,
      controlHeaders: require('./engine-access.cjs').controlHeaders(profile)
    };
    return inspect(profile, socket, route, { ...control, onTransit });
  }
  function noteTransit(phase) {
    state.transitRecovery = { phase, at: clock() };
    publish();
  }
  function kickPool() {
    if (!poolController || checkedPoolSinceReady || checkingPool || !deps.replaceEngine || stopped || transition) return;
    checkedPoolSinceReady = true;
    const profile = transport, sequence = readySequence;
    const route = require('./private-route.cjs');
    const timeout = Math.min(3000, c.timeoutMs);
    const resource = '/group/' + encodeURIComponent(route.transit(profile).group) + '/delay?' +
      new URLSearchParams({ url: route.POOL_CHECK_URL, timeout: String(timeout) });
    checkingPool = Promise.resolve().then(() => stopped ? null : (deps.poolHealth || controller)(profile, resource, timeout + 1000, {
      endpoint: profile.controller, controlHeaders: require('./engine-access.cjs').controlHeaders(profile)
    })).catch(() => null).then(delays => {
      if (readySequence === sequence) poolDelays = delays;
    }).finally(() => {
      checkingPool = null;
      if (!stopped && !transition && readySequence === sequence && state.recovery.phase === 'retrying') requestRecheck(50, 'transit-pool-rechecked');
    });
  }

  function runTransitTrial(task) {
    const abort = new AbortController();
    cancelTrial = () => abort.abort();
    block('Refreshing transit pool');
    noteTransit('verifying');
    transition = task(work => bounded(work, 'CC_GUARD_VALIDATION_TIMEOUT', abort.signal)).finally(() => {
      transition = null;
      cancelTrial = null;
      if (!stopped) requestRecheck(50, 'transit-refresh-complete');
    });
    return transition;
  }

  async function verifyTransitTrial(profile, expectedIP, binding, trial, member) {
    if (stopped) throw Error('Transit refresh cancelled');
    const before = await trial(() => snapshot(profile));
    let observed;
    const exit = await trial(() => exitProbe(profile, socket => verifySocket(profile, socket, before, name => { observed = name; })));
    require('./exit-policy.cjs').assertNotMainlandExit(exit.ip);
    if (exit.country !== c.expectedCountry || exit.ip !== expectedIP || member && observed !== member) {
      throw Error('Transit candidate did not prove the fixed exit');
    }
    const after = await trial(() => snapshot(profile));
    if (JSON.stringify(before) !== JSON.stringify(after) || binding.signature !== readBinding().signature) {
      throw Error('Transit route changed during validation');
    }
    if (c.region) require('./region.cjs').assertActive(c, exit.ip);
    observeProtection();
    if (stopped) throw Error('Transit refresh cancelled');
  }

  // Transport-level health may stay green when a relay cannot reach this
  // particular VPS. Trial a bounded number of already approved pool members
  // with Guard closed, then leave only a working member selected.
  function trialSavedMember(member, expectedIP) {
    const profile = transport, binding = readBinding();
    const record = require('./private-route.cjs').transit(profile);
    const resource = '/proxies/' + encodeURIComponent(record.group);
    const options = { endpoint: profile.controller, controlHeaders: require('./engine-access.cjs').controlHeaders(profile) };
    const control = deps.selectTransit || controller;
    triedPoolMembers.add(member.name);
    recoveredExit = { ip: expectedIP, phase:null };
    return runTransitTrial(async trial => {
      try {
        assertRuntime();
        await trial(() => snapshot(profile));
        await trial(() => control(profile, resource, c.timeoutMs, { ...options, method:'PUT',body:{name:member.name} }));
        await verifyTransitTrial(profile, expectedIP, binding, trial, member.name);
        assertRuntime();
        recoveredExit = { ip: expectedIP, phase:'switched' };
      } catch {
        if (!stopped) {
          try {
            await trial(() => control(profile, resource, c.timeoutMs, { ...options, method:'DELETE' }));
            noteTransit('saved-unavailable');
          }
          catch { noteTransit('failed'); }
        }
      }
    });
  }

  // Candidate construction leaves the current route running. Only the Guard
  // can admit a replacement, after blocking payload traffic and testing it.
  function recoverPool() {
    if (!pool || !deps.replaceEngine || poolJob || stopped || transition || checkingPool ||
        consecutiveFailures < 2 || net.isIP(state.ip) !== 4) return;
    if (poolController && triedPoolMembers.size < 3) {
      const record = require('./private-route.cjs').transit(transport);
      const candidate = record.members.find(member => member.name !== state.activeTransit &&
        !triedPoolMembers.has(member.name) && Number.isFinite(poolDelays?.[member.name]) && poolDelays[member.name] > 0);
      if (candidate) {
        try { void trialSavedMember(candidate, state.ip); } catch {}
        return;
      }
    }
    const refresh = require('./transit-refresh.cjs');
    const allowed = () => (deps.transitPolicy || refresh.readPolicy)(c.name).autoFollow;
    if (!allowed() || clock() < nextPoolUpdateAt) return;
    const previous = transport, sequence = readySequence, expectedIP = state.ip;
    const networkGeneration = state.networkObservation?.generation;
    const due = () => !stopped && readySequence === sequence && transport === previous &&
      state.recovery.phase === 'retrying' && state.networkObservation?.generation === networkGeneration && allowed();
    nextPoolUpdateAt = clock() + 5 * 60 * 1000;
    const candidate = deps.transitCandidate || refresh.recoveryCandidate;
    poolJob = (async () => {
      noteTransit('looking');
      let next = await candidate(previous).catch(() => null);
      if (!next && due() && clock() >= nextPoolDownloadAt) {
        nextPoolDownloadAt = clock() + 15 * 60 * 1000;
        const subs = require('./subscriptions.cjs');
        const saved = c.engine.transit;
        const files = new Set([saved.source, ...saved.members.map(member => member.source)]);
        const result = await (deps.refreshTransitSources || subs.refreshTransitSources)(c.name, files);
        if (result.changed && due()) next = await candidate(previous);
      }
      if (busy) await busy;
      if (!due()) return;
      if (!next) { noteTransit('no-candidate'); return; }
      const previousRevision = transitRuntime.current(previous);
      const candidateProfile = transitRuntime.pin(c, next.revision);
      assertRuntime();
      next.check();
      const binding = readBinding();
      recoveredExit = { ip: expectedIP, phase:null };
      await runTransitTrial(async trial => {
        try {
          await deps.replaceEngine(candidateProfile);
          if (!allowed()) throw Error('Transit refresh cancelled');
          await verifyTransitTrial(candidateProfile, expectedIP, binding, trial);
          transitRuntime.commit(c, previousRevision, next.revision, () => {
            if (!allowed()) throw Error('Transit refresh cancelled');
            next.check();
          });
          transport = candidateProfile;
          recoveredExit = { ip: expectedIP, phase:'verified' };
          noteTransit('applied');
        } catch {
          if (!stopped) {
            try { await deps.replaceEngine(previous);noteTransit('restored'); }
            catch { noteTransit('restore-failed'); }
          }
        } finally {
          deps.watchEngine?.();
        }
      });
    })().catch(() => { if (due()) noteTransit('failed'); }).finally(() => {
      poolJob = null;
      if (!stopped && state.transitRecovery?.phase === 'looking') {
        state.transitRecovery = null;
        publish();
      }
    });
  }
  function observeProtection(){
    if(!monitor)return;
    const result=monitor.sample();state.protectionObservation=result;
    if(result.state!=='verified'){const reason=result.reason||'受管保护设置核对未通过';block(reason);if(result.state==='rechecking')requestRecheck();throw Error(reason);}
  }
  function observeNetwork() {
    if(!network)return null;
    const observed=network.sample();state.networkObservation=observed.status;
    if(observed.invalidated){block(observed.reason);if(observed.available)requestRecheck();}
    if(!observed.available)throw Error(observed.reason);
    return observed.token;
  }
  async function check() {
    if (stopped || transition) return;
    let networkToken;
    try{assertRuntime();observeProtection();networkToken=observeNetwork();}catch(e){if(!stopped)block(e.message);return;}
    if (busy) return busy;
    const validationEpoch=generation;
    busy = (async () => {
      let stage='route';
      try {
        if (deps.persist !== false && fingerprint(require('./config.cjs').load(c.name)) !== state.configHash) throw Error('Profile changed; restart Guard');
        assertRuntime();
        const checkingTransport = transport;
        const route = await bounded(() => snapshot(checkingTransport));
        stage='probe';
        const probeStarted=clock();
        let observedTransit;
        const exit = await bounded(() => exitProbe(checkingTransport, socket => verifySocket(checkingTransport, socket, route, name => { observedTransit = name; })));
        if (deps.persist !== false) {
          require('./diagnostic-timeline.cjs').record(c.name, {
            stage: 'exit-probe',
            serviceId: exit.probe || (c.probeUrl ? new URL(c.probeUrl).hostname : 'guard'),
            durationMs: Math.max(0, clock() - probeStarted),
            ok: true,
            code: exit.fallbackFrom ? 'fallback-pass' : null
          });
        }
        stage='exit';
        if (exit.ip) require('./exit-policy.cjs').assertNotMainlandExit(exit.ip);
        if (exit.country !== c.expectedCountry) throw Error('Wrong exit country');
        if (recoveredExit && exit.ip !== recoveredExit.ip) throw Error('Exit IP changed during transit recovery');
        let ipLockStatus = null;
        if (deps.persist !== false && exit.ip) {
          const lockMod = require('./exit-ip-lock.cjs');
          const lockRes = lockMod.evaluate(c, exit, { now: clock() });
          ipLockStatus = lockRes.status || lockMod.status(c);
        }
        // Verify again after the potentially slow exit probe.
        const after = await bounded(() => snapshot(checkingTransport));
        assertRuntime();
        if (JSON.stringify(route) !== JSON.stringify(after)) throw Error('Route changed during validation');
        const afterNetworkToken=observeNetwork();
        observeProtection();
        if(validationEpoch!==generation||network&&networkToken!==afterNetworkToken)throw Error('保护或网络状态在出口验证期间发生变化，旧检查结果已作废；等待重新检查。');
        if (stopped) return;
        if(c.region)require('./region.cjs').assertActive(c,exit.ip);
        if(c.region&&state.ip&&state.ip!==exit.ip){generation++;for(const pair of pairs)if(pair.protected){pair.client.destroy();pair.upstream?.destroy();pairs.delete(pair);}}
        const previousIP=state.ip;
        const tInfo = after?.transitInfo || route?.transitInfo || null;
        const active = observedTransit || tInfo?.activeTransit || null;
        if (pool && observedTransit && state.activeTransit && active !== state.activeTransit && previousIP && previousIP !== exit.ip) {
          throw Error('Exit IP changed during transit recovery');
        }
        state.ip=exit.ip;
        if(deps.persist!==false){try{require('./exit-history.cjs').record(c,exit,{now:clock()});}catch{state.exitHistoryUnavailable=true;}}
        if(network){if(!network.confirm(networkToken))throw Error('物理网络检查已失效，请重新检查。');state.networkObservation=network.status();}
        state.state = 'ready'; state.checkedAt = new Date(clock()).toISOString(); state.expiresAt = clock() + c.ttlMs;
        state.reason = null; state.country = exit.country; state.route = route;
        if (pool && observedTransit && readySequence && active && state.activeTransit && active !== state.activeTransit && previousIP === exit.ip) noteTransit('switched');
        state.activeTransit = active;
        readySequence++;
        checkedPoolSinceReady = false;
        triedPoolMembers.clear();
        poolDelays = null;
        nextPoolUpdateAt = 0;
        if (recoveredExit) {
          if (recoveredExit.phase) noteTransit(recoveredExit.phase);
          else state.transitRecovery = null;
          recoveredExit = null;
        } else if (['looking','no-candidate','failed','restored','restore-failed','saved-unavailable'].includes(state.transitRecovery?.phase)) {
          state.transitRecovery = null;
        }
        state.transitPool = tInfo?.transitPool || null;
        state.exitIpLock = ipLockStatus;
        // A passing check through the fallback probe is still a pass; record
        // which service answered so the UI can say the primary one failed.
        state.checkCertificate = null; state.outerHop = null; state.nodeDiagnosis = null; state.exitProbe = exit.fallbackFrom ? { host: exit.probe, fallbackFrom: exit.fallbackFrom } : null;
        if (c.engine && deps.persist !== false) { try { require('./node-diagnose.cjs').clear(c); } catch {} }
        clearBackoff();
        recovery('ready','verified-fixed-route');recheckRequested=false;
        if(recoveryTimer){clearTimeout(recoveryTimer);recoveryTimer=null;}publish();
        if(c.region){try{require('./region.cjs').current(c,{status:state});}catch{
          // Keep the verified network route available for GeoIP refresh only.
          for(const pair of pairs)if(pair.protected&&!pair.regionBootstrap){pair.client.destroy();pair.upstream?.destroy();pairs.delete(pair);}
        }}
      } catch (e) {
        if(stopped||validationEpoch!==generation)return;
        // One failed measurement is not contradictory route evidence. Keep only
        // the existing, still-fresh permit, never extend it or skip per-request
        // checks. Expiry, changed network and positive failures still revoke it.
        const poolFailure=stage==='probe'&&pool&&['CC_UPSTREAM_UNREACHABLE','CC_UPSTREAM_TIMEOUT','CC_CONNECTION_CLOSED','CC_CONNECTION_UNOBSERVED'].includes(e?.code);
        const transient=stage==='probe'&&['CC_CONNECTION_CLOSED','CC_CONNECTION_UNOBSERVED','CC_EXIT_PROBE_TIMEOUT','CC_GUARD_VALIDATION_TIMEOUT'].includes(e?.code);
        const reasonCode=transient
          ? (e.code==='CC_EXIT_PROBE_TIMEOUT'||e.code==='CC_GUARD_VALIDATION_TIMEOUT'?'probe-timeout':'connection-unobserved')
          : e?.code==='CC_CONTROLLER_TIMEOUT'?'controller-timeout':'validation-failed';
        state.lastValidationFailure={at:new Date(clock()).toISOString(),stage,reasonCode,retainedFreshPermit:false};
        // A connection that never got through usually means the first hop is unreachable
        // from the bound interface. Record which hop; this changes only the explanation.
        state.outerHop=null;
        let outerHopResult=null;
        if(transient&&c.engine&&deps.persist!==false){
          try{const hop=await bounded(()=>require('./private-engine.cjs').outerReachable(transport));
            outerHopResult=hop;
            if(hop.checked&&!hop.reachable){state.outerHop={role:hop.role,reachable:false};state.lastValidationFailure.reasonCode='outer-unreachable';e=require('./private-engine.cjs').outerUnreachable(transport,hop);}}catch{}
          if(stopped||validationEpoch!==generation)return;
        }
        if(c.engine&&deps.persist!==false){
          try{
            const nd=require('./node-diagnose.cjs');
            let diag=nd.read(c,{now:clock()});
            if(!diag&&transient&&outerHopResult?.checked&&outerHopResult.reachable){
              nd.recordInferred(c,'node.forward.closed',outerHopResult.role==='transit'?'transit':'single',{observedAt:new Date(clock()).toISOString()});
              diag=nd.read(c,{now:clock()});
            }
            state.nodeDiagnosis=diag||null;
          }catch{state.nodeDiagnosis=null;}
        }else{state.nodeDiagnosis=null;}
        if(transient&&validationEpoch===generation&&ready()){
          try{
            observeProtection();const afterToken=observeNetwork();
            if(validationEpoch===generation&&(!network||networkToken===afterToken)&&ready()){
              state.lastValidationFailure.retainedFreshPermit=true;
              const shortDelay=Math.min(1000,c.intervalMs);
              if (poolFailure) kickPool();
              recovery('retrying','connection-check',shortDelay,'retained-permit-recheck');requestRecheck(shortDelay,'retained-permit-recheck');publish();return;
            }
          }catch{}
          if(stopped||validationEpoch!==generation)return;
        }
        // A checking service's certificate failure is not evidence about the
        // node or exit; keep it distinguishable from a wrong exit.
        state.checkCertificate = e?.code === 'CC_TLS_CERTIFICATE' ? { stage: e.tlsStage || null, code: e.tlsCode || null } : null;
        if (e?.exitIpLock) state.exitIpLock = e.exitIpLock;
        if (deps.persist !== false) {
          require('./diagnostic-timeline.cjs').record(c.name, {
            stage: stage === 'probe' ? 'exit-probe' : 'recovery-wait',
            serviceId: 'guard',
            durationMs: 0,
            ok: false,
            code: state.nodeDiagnosis?.code || e?.code || reasonCode
          });
        }
        block(`Validation failed: ${e.message}`);
        if (poolFailure && state.recovery.phase === 'retrying') {
          kickPool();
          recoverPool();
        }
      }
    })().finally(() => { busy = null;lastCheckEndedAt=clock();if(recheckRequested&&!stopped)requestRecheck(pendingDelayMs??Math.min(1000,c.intervalMs),pendingWaitReason); });
    return busy;
  }
  const server = http.createServer((req, res) => {
    if (req.url === '/_cac/check' && req.method === 'POST' && req.headers['x-cc-care-check'] !== '1') {
      // Web pages cannot add this header without a CORS preflight, which Guard never answers.
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end('{"accepted":false}');
    } else if (req.url === '/_cac/check' && req.method === 'POST') {
      // An explicit foreground action asks the already-running Guard to
      // refresh its own state.  It is intentionally asynchronous so a slow
      // exit probe cannot make the UI look hung.
      if (recoveryTimer) { clearTimeout(recoveryTimer); recoveryTimer = null; }
      recheckRequested = false;
      clearBackoff();
      nextPoolUpdateAt = 0;
      void check();
      res.writeHead(202, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ accepted: true, state: state.state, recovery: state.recovery }));
    } else if (req.url === '/_cac/stop' && req.method === 'POST' && typeof deps.onStopRequest === 'function') {
      // Windows has no SIGTERM for a detached process: the service manager asks
      // Guard to close itself so it can release its engine, leases and records.
      // Stopping only removes connectivity; the header keeps web pages out.
      if (req.headers['x-cc-care-check'] !== '1') { res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end('{"accepted":false}'); return; }
      res.writeHead(202, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end('{"accepted":true}', () => setImmediate(() => deps.onStopRequest()));
    } else if (req.url === '/_cac/status' && req.method === 'GET') {
      if (!transition) { try { assertRuntime(); } catch (error) { block(error.message); } }
      if (state.state === 'ready' && !ready()) block('Validation expired');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(state));
    } else { res.writeHead(405); res.end('CAC Guard accepts HTTPS CONNECT only\n'); }
  });
  server.headersTimeout = 10000; server.requestTimeout = 10000;
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); });
  server.on('clientError', (_e, socket) => socket.destroy());
  server.on('connect', async (req, client, head) => {
    client.pause();
    const pair = { client, upstream: null, protected: true, regionBootstrap: false }; pairs.add(pair);
    client.on('error', () => pair.upstream?.destroy());
    client.on('close', () => { pair.upstream?.destroy(); pairs.delete(pair); });
    const reject = () => { if (!client.destroyed) client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\nCAC route unavailable'); pair.upstream?.destroy(); pairs.delete(pair); };
    if (pairs.size > 128) return reject();
    const epoch = generation;
    // A refused request is not evidence that the verified proxy route changed.
    // Keep unsupported destinations closed without interrupting other clients.
    let host,port,stage='request';
    try {
      ({host,port}=authority(req.url));
      if (port !== 443 || net.isIP(host) || host === 'localhost' || !/^[a-zA-Z0-9.-]+$/.test(host) || !host.includes('.')) return reject();
    } catch {return reject();}
    try {
      pair.regionBootstrap=!!c.region&&require('./region.cjs').HOSTS.includes(host.toLowerCase());
      if (['stealth', 'paranoid'].includes(c.telemetry) && require('./telemetry.cjs').blocked(host)) { pair.protected = false; return reject(); }
      const developer = (c.rulesHostSuffixes || []).some(suffix => host.toLowerCase() === suffix || host.toLowerCase().endsWith('.' + suffix));
      pair.protected = !developer;
      if (developer) {
        stage='developer-upstream';
        pair.upstream = await dial(c.rulesUpstream, host, port, c.timeoutMs);
      } else {
      stage='protection';
      observeProtection();
      observeNetwork();
      if (!ready()) { wakeOnDemand(); return reject(); }
      if(c.region&&!pair.regionBootstrap){try{require('./region.cjs').current(c,{status:state});require('./region.cjs').assertActive(c,state.ip);}catch{return reject();}}
      if (deps.persist !== false && fingerprint(require('./config.cjs').load(c.name)) !== state.configHash) throw Error('Profile changed; restart Guard');
      const devAccel = port === 443 ? require('./dev-acceleration.cjs').match(c, host) : null;
      if (devAccel?.mode === 'host') {
        // Host-network pass-through for audited public dev hosts (picked up by
        // daily Clash TUN when enabled). Isolated from the protected VPS route:
        // a failure here rejects only this download, never interrupts Claude.
        pair.protected = false;
        stage='dev-host-direct';
        const dialHost = deps.dialHost || require('./dev-acceleration.cjs').dialHostDirect;
        pair.upstream = await dialHost(host, port, c.timeoutMs);
        observeProtection();
        if (!ready() || epoch !== generation || client.destroyed) return reject();
      } else {
      stage='route';
      assertRuntime();
      const route = await coalescedSnapshot();
      observeNetwork();
      if (!ready() || epoch !== generation || client.destroyed) return reject();
      stage='upstream';
      const proxyCreds = require('./engine-access.cjs').proxyCredentials(c);
      // The transit listener has its own credential (or the engine inlet one on personal cores).
      pair.upstream = await dial(devAccel ? devAccel.upstream : c.upstream, host, port, c.timeoutMs, devAccel ? require('./dev-acceleration.cjs').credentials(c) : proxyCreds);
      stage='connection-chain';
      const ctlHeaders = c.engine && !deps.inspect ? require('./engine-access.cjs').controlHeaders(c) : undefined;
      const inspectOpts = devAccel
        ? { expectedInbound: devAccel.inboundName, skipInnerVerify: true, transitPoolDev: Boolean(devAccel.isPool), ...(c.engine && !deps.inspect ? { endpoint: c.controller, controlHeaders: ctlHeaders } : {}) }
        : (c.engine && !deps.inspect ? { endpoint: c.controller, controlHeaders: ctlHeaders } : undefined);
      let usedTransit;
      await inspect(transport, pair.upstream, devAccel ? devAccel.route : route, pool && !devAccel ? {
        ...inspectOpts, onTransit: name => { usedTransit = name; }
      } : inspectOpts);
      assertRuntime();
      if (!devAccel && pool && ready() && epoch === generation && usedTransit && state.activeTransit && usedTransit !== state.activeTransit) {
        // The connector has sent only CONNECT. Verify the external address
        // through the newly selected first hop before releasing user data.
        block('Transit changed; verifying fixed exit');
        requestRecheck(50, 'transit-pool-switch');
        return reject();
      }
      stage='protection';
      observeProtection();
      observeNetwork();
      if (!ready() || epoch !== generation || client.destroyed) return reject();
      if(c.region&&!pair.regionBootstrap){try{require('./region.cjs').current(c,{status:state});require('./region.cjs').assertActive(c,state.ip);}catch{return reject();}}
      }
      }
      if (client.destroyed) return reject();
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) pair.upstream.write(head);
      pair.upstream.on('error', () => client.destroy());
      pair.upstream.on('close', () => client.destroy());
      client.setTimeout(30 * 60 * 1000, () => client.destroy());
      client.pipe(pair.upstream); pair.upstream.pipe(client); client.resume(); pair.upstream.resume();
    } catch (error) {
      // A vanished/unobserved individual connection grants no payload access.
      // It cannot invalidate a separately verified route or another stream.
      const unobserved=['CC_CONNECTION_CLOSED','CC_CONNECTION_UNOBSERVED'].includes(error?.code);
      const singleRequest=stage==='upstream'||stage==='connection-chain'&&unobserved;
      // A failed target CONNECT is not proof that the fixed route changed.
      // No client payload has been released before the chain check. Keep the
      // existing route deadline and periodic validation; never dial directly.
      // Route/chain/integrity failures still invalidate every protected stream.
      state.lastConnectionFailure={at:new Date(clock()).toISOString(),stage,reasonCode:unobserved?'connection-unobserved':error?.code==='CC_ROUTE_CHAIN_MISMATCH'?'chain-mismatch':error?.code==='CC_ROUTE_INLET_MISMATCH'?'inlet-mismatch':'request-failed',
        target:host==='assets-proxy.anthropic.com'?'claude-assets':host==='claude.ai'||host==='claude.com'?'claude-web':host==='newassets.hcaptcha.com'?'captcha':'other',
        scope:pair.protected&&!singleRequest?'protected-route':'single-request'};
      reject();
      if (pair.protected&&!singleRequest) block('Connection validation failed');
      else publish();
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(c.guardPort, '127.0.0.1', resolve); });
  publish();
  const interval = setInterval(() => {
    if (nextRecheckAt && clock() < nextRecheckAt) return;
    if (state.state === 'blocked' && ['blocked', 'stopped'].includes(state.recovery.phase)) return;
    void check();
  }, c.intervalMs);
  const expiry = setInterval(() => { if (!transition && state.state === 'ready' && !ready()) {block('Validation expired');requestRecheck();} }, 100);
  const networkInterval=network?setInterval(()=>{try{if(!transition)observeNetwork();}catch{}},Math.max(250,Math.min(c.intervalMs,1000))):null;
  const protectionInterval=monitor?setInterval(()=>{try{if(!transition)observeProtection();}catch{}},1000):null;
  await check();
  return {
    state, check,
    async close() { stopped = true;cancelTrial?.();if(recoveryTimer)clearTimeout(recoveryTimer);recoveryTimer=null;recheckRequested=false;clearInterval(interval); clearInterval(expiry); if(networkInterval)clearInterval(networkInterval);if(protectionInterval)clearInterval(protectionInterval);block('Guard stopped'); for (const s of sockets) s.destroy(); if (c.controller?.socketPath) closeControllerPool(c.controller.socketPath); await new Promise(resolve => server.close(resolve)); if (transition) await transition; },
  };
}
function status(c) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${c.guardPort}/_cac/status`, res => {
      let data = ''; res.on('data', b => { data += b; if (data.length > 65536) req.destroy(); });
      res.on('end', () => { try { const s = JSON.parse(data); if (s.configHash !== fingerprint(c) || s.name !== c.name) throw Error(); resolve(s); } catch { reject(Error('Guard identity/config mismatch')); } });
    });
    req.setTimeout(1500, () => req.destroy()); req.on('error', () => reject(Error('Guard service is unavailable')));
  });
}
function requestCheck(c) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: c.guardPort, path: '/_cac/check', method: 'POST', headers: { 'X-CC-Care-Check': '1' } }, res => {
      let data = ''; res.on('data', b => { data += b; if (data.length > 65536) req.destroy(); });
      res.on('end', () => {
        if (res.statusCode !== 202) return reject(Error(`Guard check request failed (${res.statusCode})`));
        try { resolve(JSON.parse(data)); } catch { reject(Error('Guard check response is invalid')); }
      });
    });
    req.setTimeout(1500, () => req.destroy(Error('Guard service is unavailable')));
    req.on('error', reject); req.end();
  });
}
function requestStop(c) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: c.guardPort, path: '/_cac/stop', method: 'POST', headers: { 'X-CC-Care-Check': '1' } }, res => {
      res.resume(); res.on('end', () => res.statusCode === 202 ? resolve(true) : reject(Error(`Guard stop request failed (${res.statusCode})`)));
    });
    req.setTimeout(1500, () => req.destroy(Error('Guard service is unavailable')));
    req.on('error', reject); req.end();
  });
}
module.exports = { resolveRoute, routeSnapshot, inspectConnection, authority, startGuard, status, requestCheck, requestStop, RECHECK_BACKOFF_MS, DEMAND_WAKEUP_MIN_GAP_MS };
