import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateNodeStake,
  capacityForNodeType,
  type HolderStakeRecord,
} from '../src/services/NodeStakeReconciliationService';

const NM = '0x' + '1'.repeat(40);
const OTHER = '0x' + '2'.repeat(40);
const TFUEL = (n: bigint) => n * 10n ** 18n;

const record = (source: string, amount: bigint, withdrawn = false): HolderStakeRecord => ({
  source,
  amount: amount.toString(),
  withdrawn,
});

test('capacity maps each node type to its TFuel cap', () => {
  assert.equal(capacityForNodeType(1), TFUEL(10_000n));
  assert.equal(capacityForNodeType(5), TFUEL(500_000n));
  assert.equal(capacityForNodeType(0), 0n);
  assert.equal(capacityForNodeType(9), 0n);
});

test('fully NodeManager-staked node with no outside stake is ok', () => {
  const r = evaluateNodeStake({
    nodeType: 5,
    stakedTFuel: TFUEL(500_000n),
    unstakingAmount: 0n,
    holderRecords: [record(NM, TFUEL(500_000n))],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'ok');
  assert.equal(r.outsideStake, 0n);
  assert.equal(r.onChainStake, TFUEL(500_000n));
});

test('half-full node with outside stake that eats the headroom is at_risk', () => {
  // NodeManager staked 250k of a 500k node (expects 250k of room). An outsider
  // staked 300k, so only 200k of room is left on-chain -> next stake reverts.
  const r = evaluateNodeStake({
    nodeType: 5,
    stakedTFuel: TFUEL(250_000n),
    unstakingAmount: 0n,
    holderRecords: [record(NM, TFUEL(250_000n)), record(OTHER, TFUEL(300_000n))],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'at_risk');
  assert.equal(r.outsideStake, TFUEL(300_000n));
  assert.equal(r.onChainStake, TFUEL(550_000n));
});

test('outside stake on an already-full node is flagged but not at_risk', () => {
  // NodeManager filled the node, so it has no room it would try to use.
  const r = evaluateNodeStake({
    nodeType: 1,
    stakedTFuel: TFUEL(10_000n),
    unstakingAmount: 0n,
    holderRecords: [record(NM, TFUEL(10_000n)), record(OTHER, TFUEL(5_000n))],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'outside_stake');
});

test('source address match is case-insensitive', () => {
  const r = evaluateNodeStake({
    nodeType: 5,
    stakedTFuel: TFUEL(100_000n),
    unstakingAmount: 0n,
    holderRecords: [record(NM.toUpperCase(), TFUEL(100_000n))],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'ok');
  assert.equal(r.outsideStake, 0n);
});

test('withdrawn stake does not count toward the cap', () => {
  const r = evaluateNodeStake({
    nodeType: 5,
    stakedTFuel: TFUEL(250_000n),
    unstakingAmount: 0n,
    holderRecords: [record(NM, TFUEL(250_000n)), record(OTHER, TFUEL(300_000n), true)],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'ok');
  assert.equal(r.outsideStake, 0n);
  assert.equal(r.onChainStake, TFUEL(250_000n));
});

test('a node the manager is unwinding is not flagged at_risk', () => {
  // 200k staked + 300k in cooldown = 500k the manager already accounts for, so
  // it has no room it would try to fill. Outside stake is noted, not at_risk.
  const r = evaluateNodeStake({
    nodeType: 5,
    stakedTFuel: TFUEL(200_000n),
    unstakingAmount: TFUEL(300_000n),
    holderRecords: [record(NM, TFUEL(200_000n)), record(OTHER, TFUEL(1n))],
    nodeManagerAddress: NM,
  });
  assert.equal(r.expectedStake, TFUEL(500_000n));
  assert.equal(r.status, 'outside_stake');
});

test('unregistered node type is unknown', () => {
  const r = evaluateNodeStake({
    nodeType: 0,
    stakedTFuel: 0n,
    unstakingAmount: 0n,
    holderRecords: [],
    nodeManagerAddress: NM,
  });
  assert.equal(r.status, 'unknown');
});
