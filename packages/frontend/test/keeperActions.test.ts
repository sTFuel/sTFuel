import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Contract } from 'ethers';
import { findKeeperAction } from '../src/lib/keeperActions.ts';

const tfuel = (amount: number) => BigInt(amount) * BigInt(10) ** BigInt(18);
const BLOCK = 1000;

interface Chain {
  requests?: { readyAt: number; tip: number }[];
  head?: number;
  balance?: number;
  reserved?: number;
  paused?: boolean;
  nodesWithRoom?: string[];
  maturedNodes?: number;
}

/** A NodeManager with the given state. Reads outside of an array revert, as on the chain. */
function nodeManager({
  requests = [], head = 0, balance = 0, reserved = 0, paused = false, nodesWithRoom = ['halfFullNodes'], maturedNodes = 0,
}: Chain): Contract {
  const revert = () => { throw Object.assign(new Error('missing revert data'), { code: 'CALL_EXCEPTION' }); };
  const list = (name: string) => async () => (nodesWithRoom.includes(name) ? '0x01' : revert());
  return {
    runner: { provider: { getBlockNumber: async () => BLOCK, getBalance: async () => tfuel(balance) } },
    getAddress: async () => '0x02',
    queueLength: async () => BigInt(requests.length - head),
    wqHead: async () => BigInt(head),
    wq: async (index: bigint) => {
      const request = requests[Number(index)] ?? revert();
      return { readyAt: BigInt(request.readyAt), keeperTip: tfuel(request.tip) };
    },
    keeperTipMax: async () => tfuel(50),
    stakingPaused: async () => paused,
    getTotalTFuelReserved: async () => tfuel(reserved),
    unstakedNodesLength: async () => BigInt(maturedNodes),
    ...Object.fromEntries(
      ['halfFullNodes', 'tenkNodesEmpty', 'fiftykNodesEmpty', 'hundredkNodesEmpty', 'twoHundredkNodesEmpty', 'fiveHundredkNodesEmpty']
        .map((name) => [name, list(name)])
    ),
  } as unknown as Contract;
}

test('offers nothing when the queue is empty', async () => {
  assert.equal(await findKeeperAction(nodeManager({})), null);
});

test('offers nothing while the first request is cooling down', async () => {
  const requests = [{ readyAt: BLOCK + 1, tip: 1 }, { readyAt: BLOCK, tip: 1 }];
  assert.equal(await findKeeperAction(nodeManager({ requests })), null);
});

test('counts the ready requests from the head of the queue', async () => {
  const requests = [
    { readyAt: 0, tip: 0 }, // processed
    { readyAt: BLOCK - 1, tip: 1 },
    { readyAt: BLOCK, tip: 2 },
    { readyAt: BLOCK + 1, tip: 4 },
  ];
  assert.deepEqual(await findKeeperAction(nodeManager({ requests, head: 1 })), { type: 'pokeQueue', items: 2, tip: tfuel(3) });
});

test('limits the items and the tip of one call', async () => {
  const requests = Array.from({ length: 150 }, () => ({ readyAt: 1, tip: 1 }));
  assert.deepEqual(await findKeeperAction(nodeManager({ requests })), { type: 'pokeQueue', items: 100, tip: tfuel(50) });
});

test('offers staking only for 10k TFuel that is not reserved', async () => {
  assert.equal(await findKeeperAction(nodeManager({ balance: 13_396, reserved: 5_270 })), null);
  assert.deepEqual(await findKeeperAction(nodeManager({ balance: 15_270, reserved: 5_270 })), { type: 'stakeTFuel' });
});

test('does not offer staking while it is paused or no node has room', async () => {
  assert.equal(await findKeeperAction(nodeManager({ balance: 20_000, paused: true })), null);
  assert.equal(await findKeeperAction(nodeManager({ balance: 20_000, nodesWithRoom: [] })), null);
  assert.deepEqual(await findKeeperAction(nodeManager({ balance: 20_000, nodesWithRoom: ['tenkNodesEmpty'] })), { type: 'stakeTFuel' });
});

test('offers to update matured nodes', async () => {
  assert.deepEqual(await findKeeperAction(nodeManager({ maturedNodes: 3 })), { type: 'updateUnstakingNodes', nodes: BigInt(3) });
});
