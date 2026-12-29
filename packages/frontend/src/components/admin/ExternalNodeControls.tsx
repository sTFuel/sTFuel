'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { adminApi } from '@/lib/adminApi';
import type { NodeWithEdgeData } from './NodeList';

interface ExternalNodeControlsProps {
  node: NodeWithEdgeData;
  onClose: () => void;
  onUpdated?: () => void;
}

const inputClass =
  'w-full rounded-lg bg-gray-800 px-3 py-2 text-sm text-white outline-none ring-blue-500 focus:ring';

export const ExternalNodeControls = ({ node, onClose, onUpdated }: ExternalNodeControlsProps) => {
  const [name, setName] = useState(node.nodeId);
  const [rpcUrl, setRpcUrl] = useState(node.rpcUrl ?? '');
  const [summary, setSummary] = useState(node.summary ?? '');
  const [isRunning, setIsRunning] = useState(node.isRunning ?? null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [loading, setLoading] = useState(false);

  const isActive = node.edgeNodeData?.isActive ?? false;

  const run = async (action: () => Promise<void>) => {
    setLoading(true);
    try {
      await action();
      onUpdated?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = () =>
    run(async () => {
      await adminApi.updateExternalNode(node.id, { name, rpcUrl, summary });
      toast.success('External node updated');
      onClose();
    });

  const handleCheck = () =>
    run(async () => {
      const updated = await adminApi.refreshExternalNode(node.id);
      setIsRunning(updated.isRunning);
    });

  const handleRemove = () =>
    run(async () => {
      await adminApi.removeExternalNode(node.id);
      toast.success('External node removed');
      onClose();
    });

  return (
    <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-900/60 p-4">
        <h4 className="text-lg font-semibold">Edit External Node</h4>
        <input
          type="text"
          aria-label="Name"
          placeholder="Name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          className={inputClass}
        />
        <input
          type="text"
          aria-label="RPC URL"
          placeholder="RPC URL (optional)"
          value={rpcUrl}
          onChange={(e) => setRpcUrl(e.target.value)}
          className={inputClass}
        />
        <textarea
          aria-label="Node summary"
          placeholder="Node summary (needed to register)"
          value={summary}
          rows={3}
          onChange={(e) => setSummary(e.target.value)}
          className={`${inputClass} font-mono text-xs`}
        />
        <button
          onClick={handleSave}
          disabled={loading || !name.trim()}
          className="w-full rounded-lg bg-blue-600 px-4 py-2 font-medium text-white transition hover:bg-blue-700 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-600"
        >
          Save
        </button>
      </div>

      <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-900/60 p-4">
        <h4 className="text-lg font-semibold">Monitoring</h4>
        <p className="text-sm text-gray-400">
          {isRunning === null
            ? 'Not monitored. Add an RPC URL to check whether the node is running.'
            : isRunning
              ? 'The node answered the last check.'
              : 'The node did not answer the last check.'}
        </p>
        {node.rpcUrl && (
          <button
            onClick={handleCheck}
            disabled={loading}
            className="w-full rounded-lg bg-gray-700 px-4 py-2 font-medium text-white transition hover:bg-gray-600 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
          >
            Check now
          </button>
        )}
        <p className="text-sm text-gray-400">
          Starting, stopping and the reward fee are handled by whoever operates the node.
        </p>
        <button
          onClick={() => (confirmRemove ? handleRemove() : setConfirmRemove(true))}
          disabled={loading || isActive}
          className="w-full rounded-lg bg-red-600 px-4 py-2 font-medium text-white transition hover:bg-red-700 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-600"
        >
          {confirmRemove ? 'Confirm removal' : 'Remove from sTFuel'}
        </button>
        {isActive && (
          <p className="text-xs text-yellow-400">
            Deactivate the node in the contract before removing it.
          </p>
        )}
      </div>
    </div>
  );
};
