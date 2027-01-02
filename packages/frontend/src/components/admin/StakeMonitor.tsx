'use client';
import { useCallback, useEffect, useState } from 'react';
import { ethers } from 'ethers';
import toast from 'react-hot-toast';
import { adminApi, type NodeStakeRow, type StakeCheckResponse, type NodeStakeStatus } from '@/lib/adminApi';
import { useAuth } from '@/contexts/AuthContext';
import { getNodeManagerContract } from '@/contracts/sTFuelContract';
import { formatTFuelBigInt } from '@/lib/formatters';

// keccak256("MANAGER_ROLE")
const MANAGER_ROLE_HASH =
  '0x241ecf16d79d0f8dbfb92cbc07fe17840425976cf0667f022fe9877caa831b08';

const NODE_TYPE_LABELS: Record<number, string> = {
  1: '10k',
  2: '50k',
  3: '100k',
  4: '200k',
  5: '500k',
};

const STATUS_STYLES: Record<NodeStakeStatus, { label: string; className: string }> = {
  ok: { label: 'OK', className: 'bg-green-500/20 text-green-400' },
  outside_stake: { label: 'Outside stake', className: 'bg-yellow-500/20 text-yellow-400' },
  at_risk: { label: 'Action needed', className: 'bg-red-500/20 text-red-400' },
  unknown: { label: 'Unknown', className: 'bg-gray-600/40 text-gray-300' },
};

const shortenAddress = (address?: string) => {
  if (!address) return 'N/A';
  if (address.length <= 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
};

const errorMessage = (error: unknown, fallback: string): string => {
  if (error && typeof error === 'object') {
    const e = error as { reason?: unknown; message?: unknown };
    if (typeof e.reason === 'string') return e.reason;
    if (typeof e.message === 'string') return e.message;
  }
  return fallback;
};

export const StakeMonitor = () => {
  const { user, getProvider, getSigner } = useAuth();
  const [data, setData] = useState<StakeCheckResponse | null>(null);
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasManagerRole, setHasManagerRole] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const fetchData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setIsRefreshing(true);
    try {
      const result = await adminApi.getNodeStakeCheck();
      setData(result);
      setLoadError(null);
    } catch (error: unknown) {
      // Keep the panel quiet when the backend is not yet deployed.
      setLoadError(errorMessage(error, 'Failed to load stake check'));
    } finally {
      setIsInitialLoad(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    const interval = setInterval(() => fetchData(true), 30000);
    return () => clearInterval(interval);
  }, [fetchData]);

  useEffect(() => {
    let isMounted = true;
    const checkRole = async () => {
      if (!user?.address) {
        setHasManagerRole(false);
        return;
      }
      try {
        const provider = getProvider();
        if (!provider) return;
        const contract = getNodeManagerContract(provider);
        const hasRole = await contract.hasRole(MANAGER_ROLE_HASH, user.address);
        if (isMounted) setHasManagerRole(hasRole);
      } catch (error) {
        console.warn('Failed to verify manager role', error);
        if (isMounted) setHasManagerRole(false);
      }
    };
    checkRole();
    return () => {
      isMounted = false;
    };
  }, [user?.address, getProvider]);

  const runWithSigner = async (
    key: string,
    label: string,
    action: (contract: ethers.Contract) => Promise<ethers.ContractTransactionResponse>
  ) => {
    if (!hasManagerRole) {
      toast.error('Connect a wallet with manager role to perform this action');
      return;
    }
    setBusy(key);
    try {
      const signer = await getSigner();
      if (!signer) {
        toast.error('Failed to get wallet signer');
        return;
      }
      const contract = getNodeManagerContract(signer);
      toast.loading(`${label}...`, { id: key });
      const tx = await action(contract);
      toast.loading('Waiting for confirmation...', { id: key });
      const receipt = await tx.wait();
      toast.success(`${label} confirmed: ${receipt?.hash.slice(0, 10)}...`, { id: key });
      await fetchData(true);
    } catch (error: unknown) {
      toast.error(`Failed: ${errorMessage(error, 'Transaction failed')}`, { id: key });
    } finally {
      setBusy(null);
    }
  };

  const pauseStaking = () =>
    runWithSigner('pause', 'Pausing staking', (contract) => contract.pauseStaking());
  const resumeStaking = () =>
    runWithSigner('resume', 'Resuming staking', (contract) => contract.unpauseStaking());
  const deactivateNode = (node: NodeStakeRow) =>
    runWithSigner(`deactivate-${node.id}`, `Deactivating ${node.nodeId}`, (contract) =>
      contract.deactivateNode(ethers.getAddress(node.address))
    );

  if (isInitialLoad) {
    return <div className="text-center py-8">Loading stake check...</div>;
  }

  const stakingPaused = data?.stakingPaused ?? null;
  const flagged = (data?.nodes ?? []).filter((n) => n.status === 'at_risk');

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold">Node Stake Check</h2>
          <p className="text-sm text-gray-400">
            Compares each node&apos;s on-chain stake with what the contract expects to hold there.
          </p>
        </div>
        {isRefreshing && (
          <span className="text-sm text-gray-400 flex items-center gap-2">
            <span className="inline-block w-4 h-4 border-2 border-gray-400 border-t-transparent rounded-full animate-spin"></span>
            Refreshing...
          </span>
        )}
      </div>

      {loadError && (
        <div className="rounded-lg border border-gray-700 bg-gray-800/60 p-3 text-sm text-gray-400">
          Stake check unavailable: {loadError}
        </div>
      )}

      {data?.hasRisk && (
        <div className="rounded-lg border border-red-700 bg-red-900/30 p-4 text-sm text-red-200">
          <p className="font-semibold">One or more nodes need attention.</p>
          <p className="mt-1">
            A node below holds more stake on-chain than the contract expects, so automatic staking
            into it can fail and block deposits and redemptions. Pause staking, then deactivate the
            flagged node. User deposits, claims and redemptions keep working while staking is paused.
          </p>
        </div>
      )}

      {stakingPaused !== null && (
        <div className="flex flex-col gap-3 rounded-lg border border-gray-700 bg-gray-900/60 p-4 md:flex-row md:items-center md:justify-between">
          <span className="text-sm">
            Automatic staking is{' '}
            <span className={stakingPaused ? 'font-semibold text-yellow-400' : 'font-semibold text-green-400'}>
              {stakingPaused ? 'paused' : 'active'}
            </span>
            .
          </span>
          <div className="flex gap-2">
            {stakingPaused ? (
              <button
                onClick={resumeStaking}
                disabled={!hasManagerRole || busy !== null}
                className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-green-700 disabled:cursor-not-allowed disabled:bg-gray-600"
              >
                {busy === 'resume' ? 'Processing...' : 'Resume staking'}
              </button>
            ) : (
              <button
                onClick={pauseStaking}
                disabled={!hasManagerRole || busy !== null}
                className="rounded-lg bg-yellow-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-yellow-700 disabled:cursor-not-allowed disabled:bg-gray-600"
              >
                {busy === 'pause' ? 'Processing...' : 'Pause staking'}
              </button>
            )}
          </div>
        </div>
      )}

      {!hasManagerRole && (
        <p className="text-xs text-gray-400">
          Connect a wallet with the manager role to pause staking or deactivate a node.
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-gray-700">
              <th className="px-4 py-3 text-left">Node</th>
              <th className="px-4 py-3 text-left">Address</th>
              <th className="px-4 py-3 text-left">Type</th>
              <th className="px-4 py-3 text-right">Expected</th>
              <th className="px-4 py-3 text-right">On-chain</th>
              <th className="px-4 py-3 text-right">Outside</th>
              <th className="px-4 py-3 text-left">Status</th>
              <th className="px-4 py-3 text-left">Action</th>
            </tr>
          </thead>
          <tbody>
            {(data?.nodes ?? []).map((node) => {
              const style = STATUS_STYLES[node.status];
              return (
                <tr key={node.id} className="border-b border-gray-700">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      {node.nodeId}
                      {node.isExternal && (
                        <span className="rounded bg-gray-700 px-1.5 py-0.5 text-xs text-gray-300">
                          External
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-sm">{shortenAddress(node.address)}</td>
                  <td className="px-4 py-3 text-sm">{NODE_TYPE_LABELS[node.nodeType] ?? 'N/A'}</td>
                  <td className="px-4 py-3 text-right text-sm">{formatTFuelBigInt(node.expectedStake)}</td>
                  <td className="px-4 py-3 text-right text-sm">{formatTFuelBigInt(node.onChainStake)}</td>
                  <td className="px-4 py-3 text-right text-sm">
                    {node.outsideStake === '0' ? (
                      <span className="text-gray-500">—</span>
                    ) : (
                      <span className="text-yellow-400">{formatTFuelBigInt(node.outsideStake)}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={`rounded px-2 py-1 text-xs ${style.className}`} title={node.error}>
                      {node.error ? 'Error' : style.label}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {node.status === 'at_risk' && node.isActive && (
                      <button
                        onClick={() => deactivateNode(node)}
                        disabled={!hasManagerRole || busy !== null}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-gray-600"
                      >
                        {busy === `deactivate-${node.id}` ? 'Processing...' : 'Deactivate'}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {(data?.nodes ?? []).length === 0 && !loadError && (
          <div className="py-6 text-center text-gray-400">No nodes to check.</div>
        )}
      </div>

      {flagged.length === 0 && data && !data.hasRisk && (data?.nodes ?? []).length > 0 && (
        <p className="text-sm text-green-400">All nodes match the contract&apos;s expected stake.</p>
      )}
    </div>
  );
};
