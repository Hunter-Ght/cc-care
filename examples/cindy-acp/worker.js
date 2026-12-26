'use strict';
const readline = require('node:readline');
const { readConfig } = require('./config.js');
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function reply(id, result, error) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...(error ? {error} : {result}) }) + '\n');
}
input.on('line', (line) => {
  let request;
  try { request = JSON.parse(line); } catch { reply(null, null, { code: -32700, message: 'Parse error' }); return; }
  if (!request || typeof request !== 'object' || Array.isArray(request) || request.jsonrpc !== '2.0') {
    reply(null, null, {code: -32600, message: 'Invalid request'}); return;
  }
  if (!Object.hasOwn(request, 'id')) return;
  if (request.method !== 'detect') { reply(request.id, null, { code: -32601, message: 'Method not found' }); return; }
  let result;
  try {
    readConfig();
    result = { available: true }; // configuration present, not handshake-tested
  } catch {
    result = { available: false, reason: 'not-configured', message: 'Review config.local.json before starting a local test.' };
  }
  reply(request.id, result);
});
