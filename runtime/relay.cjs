'use strict';
const http = require('node:http');
const { tunnel } = require('./net.cjs');
const { authority } = require('./guard.cjs');
async function startRelay(upstream, port) {
  const u = new URL(upstream);
  if (!['http:', 'https:', 'socks5:'].includes(u.protocol) || !u.port || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid relay configuration');
  const sockets = new Set();
  const server = http.createServer((_q, r) => { r.writeHead(405); r.end('HTTPS CONNECT required'); });
  server.on('clientError', (_e, s) => s.destroy());
  server.on('connection', s => { sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); });
  server.on('connect', async (req, client, head) => {
    client.pause(); let remote;
    client.on('error', () => remote?.destroy()); client.on('close', () => remote?.destroy());
    try {
      const { host, port } = authority(req.url);
      remote = await tunnel(upstream, host, port);
      if (client.destroyed) return remote.destroy();
      remote.on('error', () => client.destroy()); remote.on('close', () => client.destroy());
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote); remote.pipe(client); client.resume(); remote.resume();
    } catch { client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); remote?.destroy(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { async close() { for (const s of sockets) s.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
module.exports = { startRelay };
