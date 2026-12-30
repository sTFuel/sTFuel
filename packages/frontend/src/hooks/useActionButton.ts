import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { nodeManagerContract } from '@/lib/blockchainProvider';
import { findKeeperAction, type KeeperAction } from '@/lib/keeperActions';
import { formatTFuelBigInt } from '@/lib/formatters';
import type { useContract } from './useContract';

const POLL_INTERVAL = 30_000;
// The public RPC can answer from a node that is a few blocks behind
const SETTLE_TIME = 10_000;

type Transactions = Pick<ReturnType<typeof useContract>, 'pokeQueue' | 'stakeTFuel' | 'updateUnstakingNodes'>;

const getLabel = (action: KeeperAction): string => {
  switch (action.type) {
    case 'pokeQueue':
      return `Update Queue and Earn ${formatTFuelBigInt(action.tip)} TFuel`;
    case 'stakeTFuel':
      return 'Stake TFuel';
    case 'updateUnstakingNodes':
      return 'Update Unstaking Nodes';
  }
};

/** Offers the maintenance call that the contracts need, and nothing when they need none */
export const useActionButton = ({ pokeQueue, stakeTFuel, updateUnstakingNodes }: Transactions) => {
  const [action, setAction] = useState<KeeperAction | null>(null);
  const settledAt = useRef(0);

  const refresh = useCallback(async () => {
    if (document.hidden || Date.now() < settledAt.current) return;
    try {
      const found = await findKeeperAction(nodeManagerContract);
      if (Date.now() >= settledAt.current) setAction(found);
    } catch (error) {
      // Keep what is shown; it is checked again before a transaction is sent
      console.warn('Could not check for contract maintenance:', error);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const interval = setInterval(refresh, POLL_INTERVAL);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(first);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refresh]);

  /** Hides the button after a transaction until the RPC has caught up */
  const markDone = useCallback(() => {
    settledAt.current = Date.now() + SETTLE_TIME;
    setAction(null);
    setTimeout(refresh, SETTLE_TIME);
  }, [refresh]);

  /** Returns the transaction, or null when none was sent */
  const execute = useCallback(async () => {
    let current: KeeperAction | null;
    try {
      current = await findKeeperAction(nodeManagerContract);
    } catch (error) {
      console.error('Could not check for contract maintenance:', error);
      toast.error('Could not reach the Theta network. Please try again.');
      return null;
    }

    setAction(current);
    if (current?.type !== action?.type) {
      toast('This was already done by someone else, so no transaction is needed.');
      return null;
    }

    switch (current?.type) {
      case 'pokeQueue':
        return pokeQueue(current.items.toString());
      case 'stakeTFuel':
        return stakeTFuel();
      case 'updateUnstakingNodes':
        return updateUnstakingNodes(current.nodes.toString());
      default:
        return null;
    }
  }, [action, pokeQueue, stakeTFuel, updateUnstakingNodes]);

  return { label: action && getLabel(action), execute, markDone };
};
