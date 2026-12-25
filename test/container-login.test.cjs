'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const cfg = require('../runtime/config.cjs');
const cl = require('../runtime/container-login.cjs');
const strict = require('../runtime/strict-container.cjs');
const terminal = require('../runtime/desktop-terminal.cjs');
const claude = require('./fixtures/container-cli.cjs');

async function fixture(fn) {
  const prev = process.env.CAC_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cac-clogin-'));
  process.env.CAC_HOME = home;
  try {
    const fakeBrowser = path.join(home, 'firefox');
    fs.writeFileSync(fakeBrowser, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const c = cfg.create('work', {
      expectedNode: 'fixture',
      expectedCountry: 'US',
      mode: 'guarded',
      browser: { engine: 'firefox', binary: fakeBrowser },
      region: { mode: 'exit-ip', language: 'en-US' }
    });
    await fn({ home, c, fakeBrowser });
  } finally {
    if (prev === undefined) delete process.env.CAC_HOME;
    else process.env.CAC_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('extractOAuthUrls strips ANSI codes, matches official OAuth URLs only and deduplicates', () => {
  const oauth1 = 'https://claude.ai/oauth/authorize?code=true&state=SECRET_STATE_123&code_challenge=abc';
  const oauth2 = 'https://console.anthropic.com/oauth/authorize?state=xyz';
  const text = [
    '\x1b[36mOpen this link in your browser:\x1b[0m',
    `\x1b[4m${oauth1}\x1b[0m.`,
    'Docs: https://docs.anthropic.com/en/docs/claude-code',
    'Other: https://claude.ai/pricing',
    'Evil: https://evil.example/oauth/authorize?state=1',
    `Duplicate: ${oauth1}`,
    `Second: ${oauth2}`
  ].join('\n');
  assert.deepEqual(cl.extractOAuthUrls(text), [oauth1, oauth2]);
});

test('openInDedicatedBrowser requires dedicated Firefox, never echoes secrets and refuses foreign URLs', () => fixture(async ({ c }) => {
  const opened = [];
  const oauthUrl = 'https://claude.ai/oauth/authorize?state=SUPER_SECRET_STATE&code_challenge=PKCE_XYZ';
  const res = await cl.openInDedicatedBrowser(c, oauthUrl, {
    openBrowser: async (_c, u) => { opened.push(u); }
  });
  assert.deepEqual(opened, [oauthUrl]);
  assert.equal(res.opened, true);
  assert.equal(res.host, 'claude.ai');
  assert.equal(res.path, '/oauth/authorize');
  assert.equal(res.dedicatedBrowser, true);
  assert.equal(res.defaultBrowserChanged, false);
  assert.ok(!JSON.stringify(res).includes('SUPER_SECRET_STATE'));
  assert.ok(!JSON.stringify(res).includes('PKCE_XYZ'));

  await assert.rejects(cl.openInDedicatedBrowser({ ...c, browser: null }, oauthUrl), /专用 Firefox/);
  await assert.rejects(cl.openInDedicatedBrowser(c, 'https://evil.example/oauth/authorize?state=SECRET'), /官方登录域名/);
  await assert.rejects(cl.openInDedicatedBrowser(c, 'http://claude.ai/oauth/authorize?state=SECRET'), /HTTPS/);
}));

test('createWatcher auto-opens first OAuth URL in dedicated Firefox without leaking query and degrades gracefully on failure', () => fixture(async ({ c }) => {
  const opened = [];
  let errText = '';
  const stderr = { write: s => { errText += s; } };
  const watcher = cl.createWatcher(c, {
    openBrowser: async (_c, u) => { opened.push(u); },
    stderr
  });
  const url = 'https://claude.ai/oauth/authorize?state=MY_PRIVATE_STATE&challenge=123';
  watcher.feed(Buffer.from('Paste code here\n\x1b[1m' + url.slice(0, 35)));
  watcher.feed(Buffer.from(url.slice(35) + '\x1b[0m\n'));
  watcher.feed(Buffer.from(url + '\n')); // duplicate
  await watcher.flush();
  assert.deepEqual(opened, [url]);
  assert.equal(watcher.seenCount(), 1);
  assert.match(errText, /专用 Firefox 打开 Claude 登录页/);
  assert.match(errText, /验证码/);
  assert.ok(!errText.includes('MY_PRIVATE_STATE'));

  let failErr = '';
  const failWatcher = cl.createWatcher({ ...c, browser: null }, {
    stderr: { write: s => { failErr += s; } }
  });
  failWatcher.feed(url + '\n');
  await failWatcher.flush();
  assert.match(failErr, /不会改用系统默认浏览器/);
  assert.match(failErr, /手动复制/);
  assert.ok(!failErr.includes('MY_PRIVATE_STATE'));
}));

test('desktop-terminal routes strict-login and container-backend login to strict.login without running Mac binary validator', () => fixture(async ({ c }) => {
  const events = [];
  const baseDeps = {
    ready: async () => events.push('ready'),
    regionEnsure: async () => null,
    inspect: () => ({ sessions: [] }),
    validate: () => { throw Error('native validator must not run'); },
    strictStatus: () => ({ available: true, imageReady: true }),
    strictLogin: async (cc) => { events.push('strict-login:' + cc.name); return 0; }
  };

  // Explicit strict-login purpose
  const prep1 = await terminal.prepare({ env: c.name, purpose: 'strict-login' }, baseDeps);
  const f1 = prep1.commandFile.replace(/\.command$/, '.json');
  const res1 = await terminal.execute(f1, crypto.createHash('sha256').update(fs.readFileSync(f1)).digest('hex'), baseDeps);
  assert.equal(res1.strict, true);
  assert.equal(res1.login, true);
  assert.ok(events.includes('strict-login:work'));

  // Standard 'login' purpose automatically routes to strictLogin when backend === 'container'
  events.length = 0;
  strict.setBackend(c.name, 'container', { withLock: fn => fn() });
  const prep2 = await terminal.prepare({ env: c.name, purpose: 'login' }, baseDeps);
  const f2 = prep2.commandFile.replace(/\.command$/, '.json');
  const res2 = await terminal.execute(f2, crypto.createHash('sha256').update(fs.readFileSync(f2)).digest('hex'), baseDeps);
  assert.equal(res2.strict, true);
  assert.equal(res2.login, true);
  assert.ok(events.includes('strict-login:work'));
}));

test('strict.login streams stdout/stderr through watcher and opens detected OAuth URL in dedicated Firefox', () => fixture(async ({ c }) => {
  const r = require('../runtime/region.cjs');
  const oldEnv = r.environment;
  r.environment = () => ({ TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8' });
  try {
    const calls = [], containers = new Map(), networks = new Map(), volumes = new Map();
    const imageId = 'sha256:' + 'a'.repeat(64);
    cfg.writeJSON(path.join(cfg.home(), 'strict-images', 'orbstack.json'), {
      schema: 1, context: 'orbstack', imageId, recipeHash: strict.recipeHash()
    });
    let seq = 1;
    const value = (args, key) => args[args.indexOf(key) + 1];
    const labels = args => Object.fromEntries(args.flatMap((x, i) => x === '--label' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : []));
    const gone = () => { throw Object.assign(Error('missing'), { stderr: 'No such object', status: 1 }); };
    const execFileSync = (_bin, args) => {
      calls.push(args);
      if (args[0] === 'context') return args[1] === 'show' ? 'orbstack' : 'orbstack\n';
      const a = args.slice(2);
      if (a[0] === 'version') return '27.3.1';
      if (a[0] === 'image') return JSON.stringify([{ Id: imageId, Config: { Labels: { 'local.cac.strict.env.image': String(strict.IMAGE_VERSION) } } }]);
      if (a[0] === 'inspect') { const o = containers.get(a[1]) || [...containers.values()].find(x => x.Id === a[1]); return o ? JSON.stringify([o]) : gone(); }
      if (a[0] === 'network' && a[1] === 'inspect') return networks.has(a[2]) ? JSON.stringify([networks.get(a[2])]) : gone();
      if (a[0] === 'volume' && a[1] === 'inspect') return volumes.has(a[2]) ? JSON.stringify([volumes.get(a[2])]) : gone();
      if (['network', 'volume'].includes(a[0]) && a[1] === 'create') {
        const name = a.at(-1), o = { Name: name, Id: 'obj-' + seq++, Internal: a.includes('--internal'), Driver: 'bridge', Labels: labels(a) };
        (a[0] === 'network' ? networks : volumes).set(name, o); return name;
      }
      if (a[0] === 'network' && a[1] === 'connect') { containers.get(a.at(-1)).NetworkSettings.Networks[a.at(-2)] = { Aliases: [value(a, '--alias')] }; return ''; }
      if (['create', 'run'].includes(a[0])) {
        const i = a.findIndex(x => x === strict.IMAGE || x === imageId), name = value(a, '--name'), id = (seq++).toString(16).padStart(64, '0');
        const o = { Id: id, Name: '/' + name, Image: a[i], Args: a.slice(i + 1), State: { Running: a[0] === 'run', Status: a[0] === 'run' ? 'running' : 'created' }, Config: { Entrypoint: a.includes('--entrypoint') ? [value(a, '--entrypoint')] : ['/usr/local/bin/start.sh'], Labels: labels(a), User: value(a, '--user') }, HostConfig: { ReadonlyRootfs: a.includes('--read-only'), Privileged: false, CapDrop: ['ALL'], CapAdd: [], SecurityOpt: ['no-new-privileges'] }, Mounts: [], NetworkSettings: { Networks: { [value(a, '--network')]: { Aliases: [] } } } };
        containers.set(name, o); return id;
      }
      if (a[0] === 'ps') return [...containers.values()].map(o => o.Id).join('\n');
      if (a[0] === 'rm') { for (const id of a.slice(2)) { const k = [...containers.keys()].find(x => x === id || containers.get(x).Id === id); if (k) containers.delete(k); } return ''; }
      throw Error('Unexpected ' + a[0]);
    };
    const oauthUrl = 'https://claude.ai/oauth/authorize?code=true&state=container-login-test';
    const opened = [];
    let teeOut = '', teeErr = '';
    const spawn = () => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      setImmediate(() => {
        child.stdout.write(`Browser didn't open? Use the url below to sign in:\n${oauthUrl}\n`);
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 0);
      });
      return child;
    };
    const code = await strict.login(c, null, {
      candidates: [process.execPath],
      execFileSync,
      containerCli: claude.install().containerCli,
      spawn,
      withLock: fn => fn(),
      regionEnsure: async () => ({ ip: '203.0.113.1' }),
      acquireEnvironment: () => () => {},
      acquireRegion: () => () => {},
      openBrowser: async (_c, u) => opened.push(u),
      stdout: { write: s => { teeOut += String(s); } },
      stderr: { write: s => { teeErr += String(s); } }
    });
    assert.equal(code, 0);
    assert.deepEqual(opened, [oauthUrl]);
    assert.ok(teeOut.includes(oauthUrl));
    assert.match(teeErr, /专用 Firefox 打开 Claude 登录页/);
    const createCall = calls.find(a => a[2] === 'create');
    assert.deepEqual(createCall.slice(-3), ['claude', 'auth', 'login']);
  } finally {
    r.environment = oldEnv;
  }
}));

test('localhost callback bridge validates state/Origin, forwards once via stdin and auto-closes', () => fixture(async ({ c }) => {
  const http = require('node:http');
  const net = require('node:net');

  // Parse check
  assert.equal(cl.parseLocalCallback('https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&state=abc'), null);
  const parsed = cl.parseLocalCallback('https://claude.ai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A54321%2Fcallback&state=ST_SECRET_99');
  assert.deepEqual(parsed, { port: 54321, pathname: '/callback', state: 'ST_SECRET_99' });

  // Reserve a free port for the bridge
  const probeSrv = net.createServer();
  await new Promise(r => probeSrv.listen(0, '127.0.0.1', r));
  const freePort = probeSrv.address().port;
  await new Promise(r => probeSrv.close(r));

  const forwarded = [];
  const opened = [];
  let errText = '';
  const watcher = cl.createWatcher(c, {
    openBrowser: async (_c, u) => opened.push(u),
    stderr: { write: s => { errText += String(s); } },
    forwardCallback: async (rawHttp, port) => {
      forwarded.push({ rawHttp, port });
      return Buffer.from('HTTP/1.1 302 Found\r\nLocation: https://claude.ai/login/success\r\nX-Evil: dropped\r\n\r\nOK');
    }
  });

  const oauthUrl = `https://claude.ai/oauth/authorize?response_type=code&redirect_uri=${encodeURIComponent(`http://localhost:${freePort}/callback`)}&state=ST_SECRET_99`;
  watcher.feed(oauthUrl + '\n');
  await watcher.flush();
  assert.deepEqual(opened, [oauthUrl]);
  assert.equal(watcher.activeBridges().length, 1);
  assert.match(errText, /本地回调桥接/);
  assert.ok(!errText.includes('ST_SECRET_99'));

  const get = (reqPath, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: freePort, path: reqPath, method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', b => chunks.push(b));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });

  // Wrong state refused (403)
  const badState = await get('/callback?code=AUTH123&state=WRONG');
  assert.equal(badState.status, 403);
  assert.equal(forwarded.length, 0);

  // Cross-origin request refused (403)
  const badOrigin = await get('/callback?code=AUTH123&state=ST_SECRET_99', { Origin: 'https://evil.example' });
  assert.equal(badOrigin.status, 403);
  assert.equal(forwarded.length, 0);

  // Valid single-use callback forwarded once and returns sanitized response
  const ok = await get('/callback?code=AUTH123&state=ST_SECRET_99');
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.location, 'https://claude.ai/login/success');
  assert.equal(ok.headers['x-evil'], undefined);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].port, freePort);
  assert.match(forwarded[0].rawHttp, /^GET \/callback\?code=AUTH123&state=ST_SECRET_99 HTTP\/1\.1\r\n/);
  assert.equal(watcher.activeBridges().length, 0);

  // Second request fails because bridge closed immediately after single use
  await assert.rejects(get('/callback?code=AUTH123&state=ST_SECRET_99'));
  watcher.close();
}));

test('strict.login forwards localhost OAuth callback via docker exec socat without leaking secrets in argv', () => fixture(async ({ c }) => {
  const http = require('node:http');
  const net = require('node:net');
  const r = require('../runtime/region.cjs');
  const oldEnv = r.environment;
  r.environment = () => ({ TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8' });
  try {
    const probeSrv = net.createServer();
    await new Promise(res => probeSrv.listen(0, '127.0.0.1', res));
    const cbPort = probeSrv.address().port;
    await new Promise(res => probeSrv.close(res));

    const containers = new Map(), networks = new Map(), volumes = new Map();
    const imageId = 'sha256:' + 'b'.repeat(64);
    cfg.writeJSON(path.join(cfg.home(), 'strict-images', 'orbstack.json'), {
      schema: 1, context: 'orbstack', imageId, recipeHash: strict.recipeHash()
    });
    let seq = 1;
    const value = (args, key) => args[args.indexOf(key) + 1];
    const labels = args => Object.fromEntries(args.flatMap((x, i) => x === '--label' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : []));
    const gone = () => { throw Object.assign(Error('missing'), { stderr: 'No such object', status: 1 }); };
    const execFileSync = (_bin, args) => {
      if (args[0] === 'context') return args[1] === 'show' ? 'orbstack' : 'orbstack\n';
      const a = args.slice(2);
      if (a[0] === 'version') return '27.3.1';
      if (a[0] === 'image') return JSON.stringify([{ Id: imageId, Config: { Labels: { 'local.cac.strict.env.image': String(strict.IMAGE_VERSION) } } }]);
      if (a[0] === 'inspect') { const o = containers.get(a[1]) || [...containers.values()].find(x => x.Id === a[1]); return o ? JSON.stringify([o]) : gone(); }
      if (a[0] === 'network' && a[1] === 'inspect') return networks.has(a[2]) ? JSON.stringify([networks.get(a[2])]) : gone();
      if (a[0] === 'volume' && a[1] === 'inspect') return volumes.has(a[2]) ? JSON.stringify([volumes.get(a[2])]) : gone();
      if (['network', 'volume'].includes(a[0]) && a[1] === 'create') { const name = a.at(-1), o = { Name: name, Id: 'obj-' + seq++, Internal: a.includes('--internal'), Driver: 'bridge', Labels: labels(a) }; (a[0] === 'network' ? networks : volumes).set(name, o); return name; }
      if (a[0] === 'network' && a[1] === 'connect') { containers.get(a.at(-1)).NetworkSettings.Networks[a.at(-2)] = { Aliases: [value(a, '--alias')] }; return ''; }
      if (['create', 'run'].includes(a[0])) { const i = a.findIndex(x => x === strict.IMAGE || x === imageId), name = value(a, '--name'), id = (seq++).toString(16).padStart(64, '0'); const o = { Id: id, Name: '/' + name, Image: a[i], Args: a.slice(i + 1), State: { Running: a[0] === 'run', Status: a[0] === 'run' ? 'running' : 'created' }, Config: { Entrypoint: a.includes('--entrypoint') ? [value(a, '--entrypoint')] : ['/usr/local/bin/start.sh'], Labels: labels(a), User: value(a, '--user') }, HostConfig: { ReadonlyRootfs: a.includes('--read-only'), Privileged: false, CapDrop: ['ALL'], CapAdd: [], SecurityOpt: ['no-new-privileges'] }, Mounts: [], NetworkSettings: { Networks: { [value(a, '--network')]: { Aliases: [] } } } }; containers.set(name, o); return id; }
      if (a[0] === 'ps') return [...containers.values()].map(o => o.Id).join('\n');
      if (a[0] === 'rm') { for (const id of a.slice(2)) { const k = [...containers.keys()].find(x => x === id || containers.get(x).Id === id); if (k) containers.delete(k); } return ''; }
      throw Error('Unexpected ' + a[0]);
    };

    const oauthUrl = `https://claude.ai/oauth/authorize?redirect_uri=${encodeURIComponent(`http://localhost:${cbPort}/callback`)}&state=EXEC_STATE_42`;
    let execArgs = null, execStdin = '';
    let finishMain;
    const spawn = (_bin, args) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => {};
      if (args.includes('exec')) {
        execArgs = args;
        child.stdin.on('data', b => { execStdin += b.toString('utf8'); });
        child.stdin.on('end', () => {
          child.stdout.end('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<h1>Logged in</h1>');
          child.emit('close', 0);
        });
        return child;
      }
      finishMain = () => { child.stdout.end(); child.stderr.end(); child.emit('exit', 0); };
      setImmediate(() => child.stdout.write(oauthUrl + '\n'));
      return child;
    };

    const code = await strict.login(c, null, {
      candidates: [process.execPath],
      execFileSync,
      containerCli: claude.install().containerCli,
      spawn,
      withLock: fn => fn(),
      regionEnsure: async () => ({ ip: '203.0.113.1' }),
      acquireEnvironment: () => () => {},
      acquireRegion: () => () => {},
      openBrowser: async () => {
        // Simulate dedicated Firefox following OAuth redirect to localhost callback
        const resp = await new Promise((resolve, reject) => {
          const req = http.get(`http://127.0.0.1:${cbPort}/callback?code=SECRET_CODE_77&state=EXEC_STATE_42`, res => {
            const parts = [];
            res.on('data', b => parts.push(b));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
          });
          req.on('error', reject);
        });
        assert.equal(resp.status, 200);
        assert.equal(resp.body, '<h1>Logged in</h1>');
        finishMain();
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} }
    });
    assert.equal(code, 0);
    assert.ok(Array.isArray(execArgs));
    assert.equal(execArgs[2], 'exec');
    assert.equal(execArgs[3], '-i');
    assert.equal(execArgs[5], 'socat');
    assert.equal(execArgs[7], `TCP:127.0.0.1:${cbPort}`);
    assert.ok(!execArgs.join(' ').includes('SECRET_CODE_77'), 'OAuth code must never appear in argv');
    assert.ok(!execArgs.join(' ').includes('EXEC_STATE_42'), 'OAuth state must never appear in argv');
    assert.match(execStdin, /code=SECRET_CODE_77&state=EXEC_STATE_42/);
  } finally {
    r.environment = oldEnv;
  }
}));
