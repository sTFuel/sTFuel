import type { Contract } from 'ethers';

export type KeeperAction =
  | { type: 'pokeQueue'; items: number; tip: bigint }
  | { type: 'stakeTFuel' }
  | { type: 'updateUnstakingNodes'; nodes: bigint };

// Keeps one call well below the block gas limit; the rest is offered again afterwards
const MAX_QUEUE_ITEMS = 100;
const MIN_STAKE_AMOUNT = BigInt(10_000) * BigInt(10) ** BigInt(18);
const NODE_LISTS = [
  'halfFullNodes',
  'tenkNodesEmpty',
  'fiftykNodesEmpty',
  'hundredkNodesEmpty',
  'twoHundredkNodesEmpty',
  'fiveHundredkNodesEmpty',
];

/**
 * Finds the maintenance call that would change something right now, or null.
 *
 * Everything is read from the NodeManager contract itself. The contract calls succeed
 * without doing anything when there is no work, so asking the backend, which can be
 * behind or miss an event, would offer transactions that only cost gas.
 */
export async function findKeeperAction(nodeManager: Contract): Promise<KeeperAction | null> {
  return (
    (await findReadyWithdrawals(nodeManager)) ??
    (await findStakeableTFuel(nodeManager)) ??
    (await findMaturedNodes(nodeManager))
  );
}

async function findReadyWithdrawals(nodeManager: Contract): Promise<KeeperAction | null> {
  const [length, head, blockNumber] = await Promise.all([
    nodeManager.queueLength() as Promise<bigint>,
    nodeManager.wqHead() as Promise<bigint>,
    nodeManager.runner!.provider!.getBlockNumber(),
  ]);
  if (length === BigInt(0)) return null;

  const count = length > BigInt(MAX_QUEUE_ITEMS) ? MAX_QUEUE_ITEMS : Number(length);
  const requests = await Promise.all(
    Array.from({ length: count }, (_, i) => nodeManager.wq(head + BigInt(i)))
  );

  // The contract stops at the first request that is still cooling down. A processed
  // request reads as zeros, which means that the queue moved between the two reads.
  let items = 0;
  let tip = BigInt(0);
  for (const request of requests) {
    if (request.readyAt === BigInt(0) || request.readyAt > BigInt(blockNumber)) break;
    items++;
    tip += request.keeperTip;
  }
  if (items === 0) return null;

  const maxTip: bigint = await nodeManager.keeperTipMax();
  return { type: 'pokeQueue', items, tip: tip > maxTip ? maxTip : tip };
}

async function findStakeableTFuel(nodeManager: Contract): Promise<KeeperAction | null> {
  const [paused, reserved, balance] = await Promise.all([
    nodeManager.stakingPaused() as Promise<boolean>,
    nodeManager.getTotalTFuelReserved() as Promise<bigint>,
    nodeManager.getAddress().then((address) => nodeManager.runner!.provider!.getBalance(address)),
  ]);
  if (paused || balance < reserved + MIN_STAKE_AMOUNT) return null;

  // Without a node that has room, the contract returns without staking
  const hasRoom = await Promise.all(NODE_LISTS.map((list) => hasEntries(nodeManager, list)));
  return hasRoom.includes(true) ? { type: 'stakeTFuel' } : null;
}

async function findMaturedNodes(nodeManager: Contract): Promise<KeeperAction | null> {
  const nodes: bigint = await nodeManager.unstakedNodesLength();
  return nodes > BigInt(0) ? { type: 'updateUnstakingNodes', nodes } : null;
}

/** The lists have no length getter, but reading the first entry of an empty one reverts */
async function hasEntries(nodeManager: Contract, list: string): Promise<boolean> {
  try {
    await nodeManager[list](0);
    return true;
  } catch (error) {
    if ((error as { code?: string }).code === 'CALL_EXCEPTION') return false;
    throw error;
  }
}
