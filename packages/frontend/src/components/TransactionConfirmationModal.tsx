'use client';
import { useState } from 'react';
import Modal from '@/components/Modal';
import { formatTFuel, formatTFuelBigInt } from '@/lib/formatters';

interface TransactionDetails {
  type: 'mint' | 'burn' | 'burnAndRedeemDirect' | 'setReferralIdToAddress' | 'pokeQueue' | 'stakeTFuel' | 'updateUnstakingNodes' | 'claimTFuel';
  amount?: string;
  referralId?: string;
  referralAddress?: string;
  fee?: string;
  outputAmount?: string;
  maxNodes?: string;
  contractAddress: string;
  description: string;
}

interface TransactionConfirmationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  transactionDetails: TransactionDetails;
  loading?: boolean;
}

const TransactionConfirmationModal = ({
  isOpen,
  onClose,
  onConfirm,
  transactionDetails,
  loading = false
}: TransactionConfirmationModalProps) => {
  const [isConfirming, setIsConfirming] = useState(false);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    setIsConfirming(true);
    try {
      await onConfirm();
      onClose();
    } catch (error) {
      console.error('Transaction confirmation failed:', error);
    } finally {
      setIsConfirming(false);
    }
  };

  const getTransactionColor = () => {
    switch (transactionDetails.type) {
      case 'mint':
        return 'text-theta';
      case 'burn':
        return 'text-red-400';
      case 'burnAndRedeemDirect':
        return 'text-yellow-400';
      case 'setReferralIdToAddress':
        return 'text-blue-400';
      case 'pokeQueue':
        return 'text-tfuel-color';
      case 'stakeTFuel':
        return 'text-tfuel-color';
      case 'updateUnstakingNodes':
        return 'text-secondary-color';
      case 'claimTFuel':
        return 'text-green-400';
      default:
        return 'text-white';
    }
  };

  const isBusy = isConfirming || loading;
  const { type, amount, referralId, referralAddress, fee, outputAmount, maxNodes, contractAddress, description } = transactionDetails;

  // amount is in wei; fee and outputAmount are decimal numbers
  const rows: { label: string; value: string; className?: string }[] = [];
  if (amount) rows.push({ label: 'Amount', value: `${formatTFuelBigInt(amount)} ${type === 'mint' ? 'TFuel' : 'sTFuel'}` });
  if (referralId) rows.push({ label: 'Referral ID', value: referralId });
  if (referralAddress) rows.push({ label: 'Referral address', value: referralAddress });
  if (fee) rows.push({ label: 'Fee', value: `${formatTFuel(fee)} sTFuel` });
  if (outputAmount) rows.push({ label: 'You will receive', value: `${formatTFuel(outputAmount)} TFuel`, className: 'font-bold text-green-400' });
  if (maxNodes) rows.push({ label: 'Max nodes', value: maxNodes });
  rows.push({ label: 'Contract', value: contractAddress });

  return (
    <Modal
      title="Confirm Transaction"
      onClose={onClose}
      locked={isConfirming}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={isConfirming} className="btn btn-quiet flex-1">
            Cancel
          </button>
          <button type="button" onClick={handleConfirm} disabled={isBusy} className="btn btn-tfuel flex-1">
            {isBusy ? (
              <>
                <span className="size-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                Confirming...
              </>
            ) : (
              'Confirm'
            )}
          </button>
        </>
      }
    >
      <p className={`mb-4 text-lg font-bold ${getTransactionColor()}`}>{description}</p>
      <dl className="divide-y divide-border-dark/50 rounded-lg bg-background-dark px-4 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-4 py-3">
            <dt className="shrink-0 text-text-secondary-dark">{row.label}</dt>
            <dd className={`min-w-0 break-all text-right ${row.className ?? 'text-white'}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
};

export default TransactionConfirmationModal;
