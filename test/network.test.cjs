'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const { tunnel } = require('../runtime/net.cjs');
async function listen(server) { await new Promise(r => server.listen(0, '127.0.0.1', r)); return server.address().port; }
test('HTTP authentication and fragmented headers preserve post-header bytes', async () => {
  let received = ''; const peers = new Set();
  const server = net.createServer(s => { peers.add(s); s.on('close', () => peers.delete(s)); s.once('data', b => { received = b.toString(); s.write('HTTP/1.1 200'); setTimeout(() => s.write(' Connection Established\r\n\r\nEXTRA'), 10); }); });
  const port = await listen(server); let client;
  try {
    client = await tunnel(`http://user:p%40ss@127.0.0.1:${port}`, 'example.com', 443);
    assert.ok(received.includes(Buffer.from('user:p@ss').toString('base64')));
    const data = new Promise(r => client.once('data', r)); client.resume(); assert.equal((await data).toString(), 'EXTRA');
  } finally { client?.destroy(); for (const s of peers) s.destroy(); await new Promise(r => server.close(r)); }
});
test('SOCKS5 forwards target hostname without resolving it locally', async () => {
  const peers = new Set(); let target;
  const server = net.createServer(s => {
    peers.add(s); s.on('close', () => peers.delete(s)); let state = 0;
    s.on('data', b => {
      if (state++ === 0) s.write(Buffer.from([5, 0]));
      else { assert.equal(b[3], 3); target = b.subarray(5, 5 + b[4]).toString(); s.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])); }
    });
  });
  const port = await listen(server); let client;
  try { client = await tunnel(`socks5://127.0.0.1:${port}`, 'never-resolve.invalid', 443); assert.equal(target, 'never-resolve.invalid'); } finally { client?.destroy(); for (const s of peers) s.destroy(); await new Promise(r => server.close(r)); }
});
test('HTTPS upstream starts with TLS and never sends plaintext proxy credentials', async () => {
  const peers = new Set(); let first;
  const server = net.createServer(s => { peers.add(s); s.on('close', () => peers.delete(s)); s.once('data', b => { first = b; s.destroy(); }); });
  const port = await listen(server);
  try { await assert.rejects(tunnel(`https://user:secret@127.0.0.1:${port}`, 'example.com', 443, 300)); assert.equal(first[0], 0x16); assert.equal(first.includes(Buffer.from('CONNECT')), false); assert.equal(first.includes(Buffer.from('secret')), false); } finally { for (const s of peers) s.destroy(); await new Promise(r => server.close(r)); }
});
test('failed upstream returns an error without opening a direct target connection', async () => {
  const server = net.createServer(s => { s.resume(); s.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); }); const port = await listen(server);
  try { await assert.rejects(tunnel(`http://127.0.0.1:${port}`, 'never-resolve.invalid', 443), /rejected/); } finally { await new Promise(r => server.close(r)); }
});
test('unresponsive upstream handshake has an absolute deadline', async () => {
  const peers = new Set(); const server = net.createServer(s => { peers.add(s); s.on('close', () => peers.delete(s)); }); const port = await listen(server);
  const before = Date.now();
  try { await assert.rejects(tunnel(`http://127.0.0.1:${port}`, 'example.com', 443, 100)); assert.ok(Date.now() - before < 1500); } finally { for (const s of peers) s.destroy(); await new Promise(r => server.close(r)); }
});
