'use client';
import { useState } from 'react';
import TransactionConfirmationModal from '@/components/TransactionConfirmationModal';
import { useAuth } from '@/contexts/AuthContext';
import { useActionButton } from '@/hooks/useActionButton';
import { useContract } from '@/hooks/useContract';

export default function FloatingActionButton() {
  const contract = useContract();
  const { label, execute, markDone } = useActionButton(contract);
  const { user } = useAuth();
  const [isExecuting, setIsExecuting] = useState(false);

  const isConnected = user?.isConnected ?? false;
  const isBusy = isExecuting || contract.loading;

  const handleClick = async () => {
    setIsExecuting(true);
    try {
      if (await execute()) markDone();
    } finally {
      setIsExecuting(false);
    }
  };

  // Email wallets have no prompt of their own, so their transactions are confirmed here
  const handleConfirm = async () => {
    await contract.handleTransactionConfirm();
    markDone();
  };

  return (
    <>
      {label && (
        <div className="fixed right-4 z-40 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-4 min-[1400px]:bottom-auto min-[1400px]:top-20">
          <button
            onClick={handleClick}
            disabled={!isConnected || isBusy}
            className="flex w-[200px] items-center gap-2 rounded-xl border border-[rgba(236,136,53,0.3)] bg-[rgb(236,136,53)] px-3 py-3 text-left text-sm font-semibold leading-tight text-white shadow-xl transition-all duration-200 enabled:cursor-pointer enabled:hover:bg-[rgb(212,118,40)] enabled:active:scale-95 disabled:cursor-not-allowed disabled:opacity-80"
          >
            {isBusy ? (
              <>
                <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-white border-t-transparent" />
                Processing...
              </>
            ) : (
              <span>
                {label}
                {!isConnected && <span className="mt-1 block text-xs font-normal">Connect a wallet to do this</span>}
              </span>
            )}
          </button>
        </div>
      )}

      {contract.pendingTransaction && (
        <TransactionConfirmationModal
          isOpen={contract.showConfirmation}
          onClose={contract.handleTransactionCancel}
          onConfirm={handleConfirm}
          transactionDetails={contract.pendingTransaction}
          loading={contract.loading}
        />
      )}
    </>
  );
}
