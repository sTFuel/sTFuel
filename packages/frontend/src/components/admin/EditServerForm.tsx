'use client';
import { useState } from 'react';
import { adminApi, Server } from '@/lib/adminApi';
import toast from 'react-hot-toast';

interface EditServerFormProps {
  server: Server;
  onSaved: (server: Server) => void;
  onCancel: () => void;
}

const inputClass =
  'w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500';

export const EditServerForm = ({ server, onSaved, onCancel }: EditServerFormProps) => {
  const [ipAddress, setIpAddress] = useState(server.ipAddress);
  const [maxEdgeNodes, setMaxEdgeNodes] = useState(server.maxEdgeNodes.toString());
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const updated = await adminApi.updateServer(server.id, {
        ipAddress,
        maxEdgeNodes: Number(maxEdgeNodes),
      });
      toast.success('Server updated');
      onSaved(updated);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update server');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="mb-4 p-4 border border-gray-700 rounded-lg space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <label className="block text-sm font-medium">
          <span className="block mb-2">Address</span>
          <input
            type="text"
            value={ipAddress}
            onChange={(e) => setIpAddress(e.target.value)}
            className={inputClass}
            required
          />
        </label>
        <label className="block text-sm font-medium">
          <span className="block mb-2">Max Edge Nodes</span>
          <input
            type="number"
            min="1"
            value={maxEdgeNodes}
            onChange={(e) => setMaxEdgeNodes(e.target.value)}
            className={inputClass}
            required
          />
        </label>
      </div>
      <p className="text-xs text-gray-400">
        If you moved the manager to a new machine, enter its new address here. The nodes stay linked.
      </p>
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 disabled:cursor-not-allowed rounded-lg text-sm font-medium transition-colors"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium transition-colors"
        >
          Cancel
        </button>
      </div>
    </form>
  );
};
