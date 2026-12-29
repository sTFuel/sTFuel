import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAddress, parseRpcUrl, parseSummary } from '../src/services/nodeSummary';

const address = '0x' + 'ab'.repeat(20);
const summary = address + '11'.repeat(241);

test('parseSummary reads the address and normalises the hex', () => {
  assert.deepEqual(parseSummary(summary), { summary, address });
  assert.deepEqual(parseSummary(`  ${summary.slice(2).toUpperCase()}\n`), { summary, address });
});

test('parseSummary rejects what the contract would reject', () => {
  assert.throws(() => parseSummary(summary + '11'), /261 bytes/);
  assert.throws(() => parseSummary(address), /261 bytes/);
  assert.throws(() => parseSummary(summary.slice(0, -1) + 'z'), /hex string/);
});

test('parseAddress lowercases and rejects invalid addresses', () => {
  assert.equal(parseAddress(' 0x3E245bC5879884750469f4CEe67AF4e5c70C0040 '.toLowerCase()), '0x3e245bc5879884750469f4cee67af4e5c70c0040');
  assert.throws(() => parseAddress('0x1234'), /Invalid node address/);
});

test('parseRpcUrl adds the default path and rejects unsafe URLs', () => {
  assert.equal(parseRpcUrl('http://203.0.113.10:17888'), 'http://203.0.113.10:17888/rpc');
  assert.equal(parseRpcUrl('https://node.example.com/custom'), 'https://node.example.com/custom');
  assert.throws(() => parseRpcUrl('203.0.113.10:17888'), /RPC URL/);
  assert.throws(() => parseRpcUrl('file:///etc/passwd'), /http/);
  assert.throws(() => parseRpcUrl('http://user:pw@host:17888'), /credentials/);
});
