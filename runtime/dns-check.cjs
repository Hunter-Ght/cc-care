'use strict';
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');
const { probe } = require('./net.cjs');
const { routeSnapshot, inspectConnection } = require('./guard.cjs');

function question(name = 'whoami.cloudflare', type = 16, klass = 3) {
  const id = crypto.randomInt(65536); const header = Buffer.alloc(12);
  header.writeUInt16BE(id); header.writeUInt16BE(0x100, 2); header.writeUInt16BE(1, 4);
  const labels = name.split('.').map(s => { const b = Buffer.from(s); if (!b.length || b.length > 63) throw Error('Invalid DNS question'); return Buffer.concat([Buffer.from([b.length]), b]); });
  const tail = Buffer.alloc(5); tail.writeUInt16BE(type, 1); tail.writeUInt16BE(klass, 3);
  return { id, name, type, klass, bytes: Buffer.concat([header, ...labels, tail]) };
}
function dnsName(buf, start) {
  let offset = start; let end; const seen = new Set(); const labels = [];
  for (let steps = 0; steps < 128; steps++) {
    if (offset >= buf.length || seen.has(offset)) throw Error('Invalid compressed DNS name'); seen.add(offset);
    const n = buf[offset++];
    if ((n & 0xc0) === 0xc0) { if (offset >= buf.length) throw Error('Truncated DNS pointer'); const next = ((n & 0x3f) << 8) | buf[offset++]; end ??= offset; offset = next; continue; }
    if (n & 0xc0 || n > 63 || offset + n > buf.length) throw Error('Invalid DNS label');
    if (!n) return { name: labels.join('.').toLowerCase(), end: end ?? offset };
    labels.push(buf.subarray(offset, offset + n).toString('ascii')); offset += n;
  }
  throw Error('Excessive DNS name');
}
function answers(buf, q) {
  if (buf.length < 12 || buf.readUInt16BE(0) !== q.id || !(buf.readUInt16BE(2) & 0x8000) || (buf.readUInt16BE(2) & 0x020f) || buf.readUInt16BE(4) !== 1) throw Error('Invalid DNS response');
  const query = dnsName(buf, 12); let offset = query.end;
  if (offset + 4 > buf.length || query.name !== q.name || buf.readUInt16BE(offset) !== q.type || buf.readUInt16BE(offset + 2) !== q.klass) throw Error('DNS question mismatch');
  offset += 4; const result = [];
  for (let i = 0; i < buf.readUInt16BE(6); i++) {
    const owner = dnsName(buf, offset); offset = owner.end;
    if (offset + 10 > buf.length) throw Error('Truncated DNS answer');
    const type = buf.readUInt16BE(offset); const klass = buf.readUInt16BE(offset + 2); const length = buf.readUInt16BE(offset + 8); offset += 10;
    const end = offset + length; if (end > buf.length) throw Error('Truncated DNS RDATA');
    if (type === 16 && klass === 3 && owner.name === q.name) {
      let text = ''; while (offset < end) { const n = buf[offset++]; if (offset + n > end) throw Error('Invalid TXT record'); text += buf.subarray(offset, offset + n).toString('ascii'); offset += n; }
      if (net.isIP(text)) result.push(text);
    }
    offset = end;
  }
  return result;
}
function query(host, port, tcp, timeoutMs = 4000, q = question()) {
  if (!net.isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(Error('DNS endpoint must be an IP and a valid port'));
  return new Promise((resolve, reject) => {
    const socket = tcp ? new net.Socket() : dgram.createSocket(net.isIP(host) === 6 ? 'udp6' : 'udp4'); let finished = false;
    const finish = (err, data) => { if (finished) return; finished = true; clearTimeout(timer); if (tcp) socket.destroy(); else socket.close(); if (err) reject(err); else { try { resolve(answers(data, q)); } catch (e) { reject(e); } } };
    const timer = setTimeout(() => finish(Error('DNS diagnostic timeout')), timeoutMs);
    socket.on('error', () => finish(Error('DNS diagnostic unavailable')));
    if (tcp) {
      let buf = Buffer.alloc(0);
      socket.on('data', b => { buf = Buffer.concat([buf, b]); if (buf.length > 65537) return finish(Error('DNS response too large')); if (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) finish(null, buf.subarray(2, 2 + buf.readUInt16BE(0))); });
      socket.on('end', () => finish(Error('Incomplete DNS TCP response')));
      socket.connect(port, host, () => { const prefix = Buffer.alloc(2); prefix.writeUInt16BE(q.bytes.length); socket.write(Buffer.concat([prefix, q.bytes])); });
    } else {
      socket.on('message', (data, remote) => { if (remote.address === host && remote.port === port) finish(null, data); });
      socket.send(q.bytes, port, host);
    }
  });
}
async function check(c, systemDNS) {
  if (!c.engine && (!c.networkPolicy || c.networkPolicy.dns.mode === 'preserve')) throw Error('Choose a managed DNS policy before DNS path diagnostics');
  if (systemDNS && !net.isIP(systemDNS)) throw Error('System DNS must be an explicitly observed resolver IP');
  const route = await routeSnapshot(c);
  const exit = await probe(c, socket => inspectConnection(c, socket, route));
  const dnsPort=c.engine?c.engine.dnsPort:c.networkPolicy.dns.port;
  const endpoints = [['local_udp', '127.0.0.1', dnsPort, false], ['local_tcp', '127.0.0.1', dnsPort, true]];
  if (systemDNS) endpoints.push(['selected_resolver_udp', systemDNS, 53, false], ['selected_resolver_tcp', systemDNS, 53, true]);
  const paths = {};
  for (const [label, host, port, tcp] of endpoints) {
    try { const observed = await query(host, port, tcp, c.timeoutMs); paths[label] = observed.includes(exit.ip) ? 'same_exit' : observed.length ? 'different_exit' : 'unconfirmed'; }
    catch { paths[label] = 'unconfirmed'; }
  }
  // Never disclose a public IP in diagnostic output. This is an uncached-path claim only if tested separately.
  return { schema: 1, paths, passed: Object.values(paths).every(x => x === 'same_exit'), coverage: 'selected-diagnostic-paths-only', browserDoH: 'unverified', macOSSystemResolver: 'unverified', cacheBypass: 'not-guaranteed', fallbackTested: false, systemTUNProven: false, noLeakClaim: false };
}
module.exports = { question, dnsName, answers, query, check };
