'use client';
import { useState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ethers } from 'ethers';
import { useAuth } from '@/contexts/AuthContext';
import { useContract } from '@/hooks/useContract';
import { useAPR } from '@/hooks/useAPR';
import { useBlockchainData } from '@/hooks/useBlockchainData';
import { useOpenWalletModal } from '@/contexts/WalletModalContext';
import AmountInput from '@/components/AmountInput';
import { ArrowRightIcon } from '@/components/icons';
import StatsCard from '@/components/StatsCard';
import TransactionConfirmationModal from '@/components/TransactionConfirmationModal';
import { formatTFuel, formatTFuelBigInt, formatNumber, parseTFuel } from '@/lib/formatters';

// Left in the wallet by the Max button so that the mint can still pay its network fee
const GAS_RESERVE = ethers.parseEther('5');

function HomeContent() {
  const searchParams = useSearchParams();
  const { user, getProvider } = useAuth();
  const openWalletModal = useOpenWalletModal();
  const { 
    mint, 
    getMintFeeBps,
    showConfirmation,
    pendingTransaction,
    handleTransactionConfirm,
    handleTransactionCancel,
    isTransactionExecuting
  } = useContract();
  const { apr, loading: aprLoading, error: aprError } = useAPR();
  const { data: blockchainData, loading: blockchainLoading, unavailable } = useBlockchainData();
  
  const [tfuelAmount, setTfuelAmount] = useState('');
  const [mintError, setMintError] = useState<string | null>(null);
  
  // Use transaction execution state from useContract hook
  const mintLoading = isTransactionExecuting('mint');
  const [mintFeeBps, setMintFeeBps] = useState<number>(20); // Default 0.2%
  const [exchangeRate, setExchangeRate] = useState<number>(1);
  const [wasMinting, setWasMinting] = useState(false);

  const [tfuelBalance, setTfuelBalance] = useState<bigint | null>(null);

  // Get referral ID from URL
  const referralId = searchParams.get('referralID');

  // Clear amount when mint transaction completes
  useEffect(() => {
    if (wasMinting && !mintLoading) {
      // Transaction just finished
      setTfuelAmount('');
      setWasMinting(false);
    } else if (mintLoading && !wasMinting) {
      // Transaction just started
      setWasMinting(true);
    }
  }, [mintLoading, wasMinting]);

  // Update exchange rate from blockchain data
  useEffect(() => {
    if (blockchainData.exchangeRate > 0) {
      setExchangeRate(blockchainData.exchangeRate);
    }
  }, [blockchainData.exchangeRate]);
  

  // Load contract data for fees
  useEffect(() => {
    const loadContractData = async () => {
      try {
        const feeBps = await getMintFeeBps();
        if (feeBps) {
          setMintFeeBps(Number(feeBps));
        }
      } catch (error) {
        console.error('Error loading contract data:', error);
      }
    };

    loadContractData();
  }, []);

  // Load the TFuel balance on connect and again after each mint
  useEffect(() => {
    let cancelled = false;
    const loadBalance = async () => {
      if (!user?.address) {
        setTfuelBalance(null);
        return;
      }
      try {
        const balance = await getProvider()?.getBalance(user.address);
        if (!cancelled && balance !== undefined) setTfuelBalance(balance);
      } catch (error) {
        console.error('Error loading TFuel balance:', error);
      }
    };
    if (!mintLoading) loadBalance();
    return () => {
      cancelled = true;
    };
    // getProvider changes on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.address, mintLoading]);

  const hasAmount = parseFloat(tfuelAmount) > 0;
  const balanceError =
    tfuelBalance !== null && hasAmount && parseTFuel(tfuelAmount) > tfuelBalance
      ? 'This is more TFuel than your wallet holds'
      : undefined;

  const handleMax = () => {
    if (tfuelBalance === null) return;
    setTfuelAmount(tfuelBalance > GAS_RESERVE ? ethers.formatEther(tfuelBalance - GAS_RESERVE) : '0');
  };

  const handleMint = async () => {
    if (!user?.isConnected) {
      setMintError('Please connect your wallet first');
      return;
    }

    if (!tfuelAmount || parseFloat(tfuelAmount) <= 0) {
      setMintError('Please enter a valid TFuel amount');
      return;
    }

    setMintError(null);

    try {
      const amount = parseTFuel(tfuelAmount);
      await mint(amount.toString(), referralId || undefined);
      // Amount will be cleared by useEffect when transaction completes
    } catch (error: any) {
      setMintError(error.message || 'Minting failed');
      setWasMinting(false); // Reset if error occurs before execution starts
    }
  };

  const calculateFee = () => {
    if (!tfuelAmount || parseFloat(tfuelAmount) <= 0) return '0';
    const amount = parseFloat(tfuelAmount);
    const fee = (amount * mintFeeBps) / 10000;
    return formatTFuel(fee);
  };

  const calculateStfuelOutput = () => {
    if (!tfuelAmount || parseFloat(tfuelAmount) <= 0) return '0';
    const amount = parseFloat(tfuelAmount);
    const fee = (amount * mintFeeBps) / 10000;
    const netAmount = amount - fee;
    const stfuelAmount = netAmount / exchangeRate;
    return formatTFuel(stfuelAmount);
  };

  // Calculate staking percentage
  const stakingPercentage = blockchainData.totalStakedTFuel !== '0' && blockchainData.netAssetsBackingShares !== '0' 
    ? ((parseFloat(blockchainData.totalStakedTFuel) / parseFloat(blockchainData.netAssetsBackingShares)) * 100).toFixed(1)
    : '0';

  const chainValue = (value: string) => (unavailable ? '–' : value);

  return (
    <div className="flex flex-col gap-8 md:gap-12">
      {/* Hero Section */}
      <section className="flex flex-col items-center gap-3 text-center md:gap-4">
        <h1 className="text-balance text-3xl font-bold leading-tight tracking-tight text-white sm:text-4xl md:text-5xl">
          The Liquid Staking Solution for <span className="text-tfuel-color">TFuel</span>
        </h1>
        <p className="max-w-2xl text-base text-gray-color md:text-lg">
          Instantly mint sTFuel by staking your TFuel, earning rewards while maintaining liquidity in the <span className="text-theta-color">Theta</span> ecosystem.
        </p>
      </section>

      {/* Stats Section */}
      <section className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatsCard
          label="sTFuel Supply"
          loading={blockchainLoading}
          value={chainValue(formatNumber(parseFloat(formatTFuelBigInt(blockchainData.totalSupply))))}
        />
        <StatsCard
          label="TFuel Backing"
          loading={blockchainLoading}
          value={chainValue(formatNumber(parseFloat(formatTFuelBigInt(blockchainData.netAssetsBackingShares))))}
          color="tfuel"
        />
        <StatsCard
          label="TFuel Staked"
          loading={blockchainLoading}
          value={chainValue(`${stakingPercentage}%`)}
          color="theta"
        />
        <StatsCard
          label="Approx. APR"
          loading={aprLoading}
          value={aprError ? '–' : `${formatNumber(apr)}%`}
          color="secondary"
        />
      </section>

      {/* Mint Section */}
      <section className="mx-auto w-full max-w-lg rounded-xl border border-border-dark/50 bg-card-dark p-4 sm:p-8">
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Mint New <span className="text-tfuel-color">sTFuel</span>
        </h2>
        {referralId && <p className="mt-1 text-sm text-theta">Referral ID: {referralId}</p>}

        <div className="mt-5 flex flex-col gap-4">
          <AmountInput
            id="tfuel-amount"
            label="TFuel amount"
            value={tfuelAmount}
            onChange={setTfuelAmount}
            onMax={user?.isConnected ? handleMax : undefined}
            maxDisabled={tfuelBalance === null}
            hint={tfuelBalance !== null ? `Balance: ${formatNumber(parseFloat(formatTFuelBigInt(tfuelBalance)))}` : undefined}
            error={balanceError}
          />

          <dl className="space-y-3 rounded-lg bg-background-dark p-4 text-sm sm:text-base">
            <div className="flex justify-between gap-4">
              <dt className="text-text-secondary-dark">Current rate</dt>
              <dd className="flex items-center gap-1.5 whitespace-nowrap font-medium text-white">
                <img src="/logo-128.png" alt="" className="size-5" />
                1 =
                <img src="/tfuel-128.png" alt="" className="size-5" />
                {blockchainLoading ? '...' : chainValue(exchangeRate.toFixed(6))}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-text-secondary-dark">Fee ({mintFeeBps / 100}%)</dt>
              <dd className="font-medium text-white">{calculateFee()} TFuel</dd>
            </div>
            <div className="flex justify-between gap-4 border-t border-border-dark/50 pt-3">
              <dt className="text-text-secondary-dark">You will receive</dt>
              <dd className="font-bold text-white">
                {blockchainLoading ? '...' : chainValue(calculateStfuelOutput())} sTFuel
              </dd>
            </div>
          </dl>

          {mintError && (
            <div role="alert" className="rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
              {mintError}
            </div>
          )}

          {user?.isConnected ? (
            <button
              type="button"
              onClick={handleMint}
              disabled={mintLoading || !hasAmount || Boolean(balanceError)}
              className="btn btn-tfuel w-full"
            >
              {mintLoading ? 'Minting...' : hasAmount ? 'Mint sTFuel' : 'Enter an amount'}
            </button>
          ) : (
            <button type="button" onClick={openWalletModal} className="btn btn-tfuel w-full">
              Connect Wallet to Mint
            </button>
          )}
        </div>
      </section>

      {/* Other ways in */}
      <section className="mx-auto flex w-full max-w-lg flex-col gap-3 text-center">
        <p className="text-gray-color">Or, get sTFuel on the open market.</p>
        <a
          href="https://thetaswap.org/swap?tokenAddressInput=0x4dc08b15ea0e10b96c41aec22fab934ba15c983e&tokenAddressOutput=0xA8018DC82eb5720B25A1d6d0FD413B9E26cAf19F"
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-theta group"
        >
          Buy sTFuel on ThetaSwap
          <ArrowRightIcon className="transition-transform group-hover:translate-x-1" />
        </a>
        <Link href="/whitepaper" className="btn btn-quiet">Why Buy sTFuel</Link>
      </section>

      {/* Transaction Confirmation Modal */}
      {pendingTransaction && (
        <TransactionConfirmationModal
          isOpen={showConfirmation}
          onClose={handleTransactionCancel}
          onConfirm={handleTransactionConfirm}
          transactionDetails={pendingTransaction}
          loading={mintLoading || isTransactionExecuting('mint')}
        />
      )}
    </div>
  );
}

export default function Home() {
  return (
    <Suspense
      fallback={
        <h1 className="text-balance text-center text-3xl font-bold leading-tight tracking-tight text-white sm:text-4xl md:text-5xl">
          The Liquid Staking Solution for <span className="text-tfuel-color">TFuel</span>
        </h1>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
