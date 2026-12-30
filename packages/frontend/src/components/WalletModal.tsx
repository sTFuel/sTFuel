'use client';
import { useEffect, useState } from 'react';
import Modal from '@/components/Modal';
import { useAuth } from '@/contexts/AuthContext';

type WalletType = 'walletconnect' | 'magic';

const wallets: { type: WalletType; name: string; hint: string; logo: string }[] = [
  { type: 'walletconnect', name: 'WalletConnect', hint: 'Use a wallet app or browser wallet', logo: '/walletConnect.png' },
  { type: 'magic', name: 'Magic Link', hint: 'Sign in with your email', logo: '/MagicLogo.png' },
];

const WalletModal = ({ onClose }: { onClose: () => void }) => {
  const { user, loginWithWalletConnect, loginWithMagic } = useAuth();
  const [connecting, setConnecting] = useState<WalletType | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isConnected = Boolean(user?.isConnected && user.address);
  useEffect(() => {
    if (isConnected) onClose();
  }, [isConnected, onClose]);

  const connect = async (type: WalletType) => {
    setConnecting(type);
    setError(null);
    try {
      if (type === 'walletconnect') {
        await loginWithWalletConnect();
      } else {
        await loginWithMagic(''); // Magic asks for the email in its own dialog
      }
    } catch (err) {
      console.error('Wallet connection error:', err);
      setError((err as Error)?.message || 'Could not connect. Please try again.');
    } finally {
      setConnecting(null);
    }
  };

  return (
    <Modal title="Connect Wallet" onClose={onClose}>
      {error && (
        <div role="alert" className="mb-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
          {error}
        </div>
      )}
      <div className="space-y-3">
        {wallets.map((wallet) => (
          <button
            key={wallet.type}
            type="button"
            onClick={() => connect(wallet.type)}
            disabled={connecting !== null}
            className="flex w-full cursor-pointer items-center gap-4 rounded-lg border border-border-dark bg-background-dark p-4 text-left transition-colors hover:border-tfuel disabled:cursor-not-allowed disabled:opacity-50"
          >
            {connecting === wallet.type ? (
              <span className="size-8 animate-spin rounded-full border-2 border-tfuel border-t-transparent" />
            ) : (
              <img src={wallet.logo} alt="" className="size-8 object-contain" />
            )}
            <span>
              <span className="block font-bold text-white">{wallet.name}</span>
              <span className="block text-sm text-text-secondary-dark">{wallet.hint}</span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
};

export default WalletModal;
