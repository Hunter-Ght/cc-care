'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const net = require('node:net');
const { question, answers, query } = require('../runtime/dns-check.cjs');
const { parseInfo, resolverCategory } = require('../runtime/system-network.cjs');
function reply(q) {
  const data = Buffer.from('203.0.113.19'); const record = Buffer.alloc(12);
  record.writeUInt16BE(0xc00c); record.writeUInt16BE(16, 2); record.writeUInt16BE(3, 4); record.writeUInt32BE(0, 6); record.writeUInt16BE(data.length + 1, 10);
  const header = Buffer.from(q); header.writeUInt16BE(0x8180, 2); header.writeUInt16BE(1, 6);
  return Buffer.concat([header, record, Buffer.from([data.length]), data]);
}
test('TXT diagnostic validates request ID, question, class and compressed records', () => {
  const q = question(); const data = reply(q.bytes); assert.deepEqual(answers(data, q), ['203.0.113.19']);
  assert.throws(() => answers(data, { ...q, id: q.id ^ 1 })); const bad = Buffer.from(data); bad.writeUInt16BE(0xc00c, 12); assert.throws(() => answers(bad, q));
  const truncated = data.subarray(0, data.length - 1); assert.throws(() => answers(truncated, q));
});
test('local DNS diagnostics cover both UDP and fragmented TCP responses', async () => {
  const udp = dgram.createSocket('udp4'); await new Promise(r => udp.bind(0, '127.0.0.1', r));
  udp.on('message', (b, remote) => udp.send(reply(b), remote.port, remote.address));
  const peers = new Set(); const tcp = net.createServer(socket => {
    peers.add(socket); socket.on('close', () => peers.delete(socket)); let data = Buffer.alloc(0);
    socket.on('data', b => { data = Buffer.concat([data, b]); if (data.length < 2 || data.length < data.readUInt16BE(0) + 2) return; const result = reply(data.subarray(2)); const prefix = Buffer.alloc(2); prefix.writeUInt16BE(result.length); socket.write(prefix.subarray(0, 1)); setTimeout(() => socket.end(Buffer.concat([prefix.subarray(1), result])), 5); });
  }); await new Promise(r => tcp.listen(0, '127.0.0.1', r));
  try { assert.deepEqual(await query('127.0.0.1', udp.address().port, false), ['203.0.113.19']); assert.deepEqual(await query('127.0.0.1', tcp.address().port, true), ['203.0.113.19']); }
  finally { udp.close(); for (const s of peers) s.destroy(); await new Promise(r => tcp.close(r)); }
});
test('unresponsive DNS lookup has a bounded timeout and disallows hostname endpoints', async () => {
  const udp = dgram.createSocket('udp4'); await new Promise(r => udp.bind(0, '127.0.0.1', r));
  try { await assert.rejects(query('127.0.0.1', udp.address().port, false, 50), /timeout/); await assert.rejects(query('untrusted.example', 53, false), /IP/); } finally { udp.close(); }
});
test('macOS IPv6 and resolver inspection distinguish core, DNS and service state', () => {
  assert.equal(parseInfo('IPv6: Off\n').disabledVerified, true); assert.equal(parseInfo('IPv6: Automatic\n').disabledVerified, false); assert.equal(parseInfo('').ipv6, 'unknown');
  assert.equal(resolverCategory('192.168.1.1'), 'private-or-link-local'); assert.equal(resolverCategory('127.0.0.1'), 'loopback'); assert.equal(resolverCategory('1.1.1.1'), 'public');
});
module.exports = { reply };
