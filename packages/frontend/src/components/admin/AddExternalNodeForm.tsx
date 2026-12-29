'use client';
import { useState } from 'react';
import { adminApi } from '@/lib/adminApi';
import toast from 'react-hot-toast';

interface AddExternalNodeFormProps {
  onSuccess: () => void;
}

const inputClass =
  'w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';

export const AddExternalNodeForm = ({ onSuccess }: AddExternalNodeFormProps) => {
  const [name, setName] = useState('');
  const [rpcUrl, setRpcUrl] = useState('');
  const [summary, setSummary] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!rpcUrl.trim() && !summary.trim()) {
      toast.error('Enter the node summary or its RPC URL');
      return;
    }

    try {
      setLoading(true);
      await adminApi.createExternalNode({
        name: name.trim(),
        rpcUrl: rpcUrl.trim() || undefined,
        summary: summary.trim() || undefined,
      });
      toast.success('External node added');
      setName('');
      setRpcUrl('');
      setSummary('');
      onSuccess();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to add external node');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
      <h3 className="text-xl font-semibold mb-1">Add External Node</h3>
      <p className="mb-4 text-sm text-gray-400">
        For a node that runs without a manager. It can be registered and staked to, but not started,
        stopped or configured from here.
      </p>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="external-name" className="block text-sm font-medium mb-2">
              Name <span className="text-red-400">*</span>
            </label>
            <input
              id="external-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="partner-node-1"
              maxLength={100}
              className={inputClass}
              required
            />
          </div>
          <div>
            <label htmlFor="external-rpc" className="block text-sm font-medium mb-2">
              RPC URL (optional)
            </label>
            <input
              id="external-rpc"
              type="text"
              value={rpcUrl}
              onChange={(e) => setRpcUrl(e.target.value)}
              placeholder="http://203.0.113.10:17888"
              className={inputClass}
            />
            <p className="mt-2 text-xs text-gray-400">
              Must be reachable from the sTFuel backend. Without it, the node is not monitored.
            </p>
          </div>
        </div>
        <div>
          <label htmlFor="external-summary" className="block text-sm font-medium mb-2">
            Node Summary
          </label>
          <textarea
            id="external-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="0x..."
            rows={3}
            className={`${inputClass} font-mono text-xs`}
          />
          <p className="mt-2 text-xs text-gray-400">
            The 261-byte summary the node operator gets from the edge node. The address is read from
            it. Leave empty to fetch it from the RPC URL.
          </p>
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 disabled:cursor-not-allowed rounded-lg font-medium transition-colors"
        >
          {loading ? 'Adding...' : 'Add External Node'}
        </button>
      </form>
    </div>
  );
};
