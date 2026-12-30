'use client';
import { useState, useEffect } from 'react';
import { useQuery } from '@apollo/client/react';
import { useAuth } from '@/contexts/AuthContext';
import { useContract } from '@/hooks/useContract';
import { GET_USER, GET_REDEMPTION_QUEUE } from '@/graphql/queries';
import { formatTFuel, formatTFuelBigInt, formatAddress, formatDate, formatNumber } from '@/lib/formatters';
import { parseTFuel } from '@/lib/formatters';
import { useOpenWalletModal } from '@/contexts/WalletModalContext';
import AmountInput from '@/components/AmountInput';
import DataTable from '@/components/DataTable';
import StatsCard from '@/components/StatsCard';
import TransactionConfirmationModal from '@/components/TransactionConfirmationModal';
import {ethers} from 'ethers';

export default function Wallet() {
  const { user, loading: authLoading } = useAuth();
  const openWalletModal = useOpenWalletModal();
  const { 
    getBalance, 
    getOwnedNFTs, 
    getReferralAddress,
    canDirectRedeem,
    setReferralIdToAddress, 
    burn, 
    burnAndRedeemDirect,
    getDirectRedeemFeeBps,
    getPPS,
    getKeeperTipBps,
    getKeeperTipMax,
    claimTFuel,
    loading: contractLoading,
    error: contractError,
    showConfirmation,
    pendingTransaction,
    handleTransactionConfirm,
    handleTransactionCancel,
    isTransactionExecuting
  } = useContract();

  const [normalRedeemAmount, setNormalRedeemAmount] = useState('');
  const [directRedeemAmount, setDirectRedeemAmount] = useState('');
  const [referralAddress, setReferralAddress] = useState('');
  const [selectedNFT, setSelectedNFT] = useState('');
  const [ownedNFTs, setOwnedNFTs] = useState<string[]>([]);
  const [directRedeemFee, setDirectRedeemFee] = useState<number>(0);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [referralError, setReferralError] = useState<string | null>(null);
  const [blockchainBalance, setBlockchainBalance] = useState<string>('0');
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [currentReferralAddress, setCurrentReferralAddress] = useState<string>('');
  const [referralAddressLoading, setReferralAddressLoading] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string>('');
  const [maxDirectRedeemAmount, setMaxDirectRedeemAmount] = useState<string>('0');
  const [pps, setPPS] = useState<number>(0);
  const [keeperTipBps, setKeeperTipBps] = useState<number>(5); // Default 0.05%
  const [keeperTipMax, setKeeperTipMax] = useState<string>('0');
  
  // Use transaction execution state from useContract hook
  const redeemLoading = isTransactionExecuting('burn') || isTransactionExecuting('burnAndRedeemDirect');
  const referralLoading = isTransactionExecuting('setReferralIdToAddress');
  const claimLoading = isTransactionExecuting('claimTFuel');
  const [wasRedeeming, setWasRedeeming] = useState(false);
  const [wasSettingReferral, setWasSettingReferral] = useState(false);

  // Clear amounts when transactions complete
  useEffect(() => {
    if (wasRedeeming && !redeemLoading) {
      // Transaction just finished
      setNormalRedeemAmount('');
      setDirectRedeemAmount('');
      setWasRedeeming(false);
    } else if (redeemLoading && !wasRedeeming) {
      // Transaction just started
      setWasRedeeming(true);
    }
  }, [redeemLoading, wasRedeeming]);

  // Clear referral address input when referral transaction completes (for Magic wallet)
  useEffect(() => {
    if (wasSettingReferral && !referralLoading) {
      // Transaction just finished
      setReferralAddress('');
      // Refresh the current referral address after a delay to allow transaction to be indexed
      if (selectedNFT) {
        setTimeout(async () => {
          await fetchReferralAddress(selectedNFT);
        }, 2000);
      }
      setWasSettingReferral(false);
    } else if (referralLoading && !wasSettingReferral) {
      // Transaction just started
      setWasSettingReferral(true);
    }
  }, [referralLoading, wasSettingReferral, selectedNFT]);

  // Always call hooks at the top level, before any conditional returns
  const { data: userData, loading: userLoading, error: userError } = useQuery(GET_USER, {
    variables: { address: user?.address },
    skip: !user?.address,
    fetchPolicy: 'network-only', // Use network-only to ensure fresh data
  });

  const { data: redemptionData, loading: redemptionLoading, error: redemptionError } = useQuery(GET_REDEMPTION_QUEUE, {
    variables: { userAddress: user?.address },
    skip: !user?.address,
    fetchPolicy: 'cache-first',
  });

  // Handle both possible data structures from the backend
  const userInfo = (userData as any)?.user || (userData as any)?.users?.edges?.[0]?.node;
  const redemptionQueue = (redemptionData as any)?.redemptionQueue?.edges?.map((edge: any) => edge.node) || [];

  // Load user's NFTs and fees
  useEffect(() => {
    const loadUserData = async () => {
      if (!user?.address) return;

      try {
        const [nfts, feeBps, pps, tipBps, tipMax] = await Promise.all([
          getOwnedNFTs(user.address),
          getDirectRedeemFeeBps(),
          getPPS(),
          getKeeperTipBps(),
          getKeeperTipMax(),
        ]);

        if (nfts) {
          setOwnedNFTs(nfts);
        } else {
          // NFT contract not configured or no NFTs owned
          setOwnedNFTs([]);
        }
        if (feeBps) {
          setDirectRedeemFee(Number(feeBps));
        }
        if (pps) {
          setPPS(parseFloat(ethers.formatUnits(pps, 18)));
        }
        if (tipBps) {
          setKeeperTipBps(Number(tipBps));
        }
        if (tipMax) {
          setKeeperTipMax(ethers.formatEther(tipMax)); // TFuel, like the fee it caps
        }
      } catch (error) {
        console.error('Error loading user data:', error);
      }
    };

    loadUserData();
  }, [user?.address, getOwnedNFTs, getDirectRedeemFeeBps, getKeeperTipBps, getKeeperTipMax]);

  // Fetch referral address when NFT is selected
  useEffect(() => {
    if (selectedNFT) {
      fetchReferralAddress(selectedNFT);
    } else {
      setCurrentReferralAddress('');
      setReferralAddress('');
    }
    setCopyFeedback(''); // Clear copy feedback when NFT changes
  }, [selectedNFT, getReferralAddress]);

  const fetchMaxDirectRedeemAmount = async () => {
    try {
      const result = await canDirectRedeem('1');
      if (result && result.length >= 2) {
        let [canRedeem, maxAmount] = result;
        maxAmount = BigInt(maxAmount) * BigInt(10_000-200) / BigInt(10_000);
        setMaxDirectRedeemAmount(maxAmount.toString());
      } else {
        setMaxDirectRedeemAmount('0');
      }
    } catch (error) {
      console.error('Error fetching max direct redeem amount:', error);
      setMaxDirectRedeemAmount('0');
    }
  };

  // Load sTFuel balance from blockchain
  useEffect(() => {
    const loadBlockchainBalance = async () => {
      if (!user?.address) {
        setBlockchainBalance('0');
        return;
      }

      setBalanceLoading(true);
      try {
        const balance = await getBalance(user.address);
        if (balance) {
          setBlockchainBalance(balance.toString());
        }
      } catch (error) {
        console.error('Error loading blockchain balance:', error);
        setBlockchainBalance('0');
      } finally {
        setBalanceLoading(false);
      }
    };

    // Runs again once a redemption finishes, so the new balance shows
    if (!redeemLoading) loadBlockchainBalance();
  }, [user?.address, getBalance, redeemLoading]);

  // Load max direct redeem amount
  useEffect(() => {
    if (!redeemLoading) fetchMaxDirectRedeemAmount();
  }, [canDirectRedeem, redeemLoading]);


  // A returning user's session takes a moment to restore
  if (!user?.isConnected && authLoading) {
    return <p className="py-20 text-center text-text-secondary-dark">Loading wallet...</p>;
  }

  if (!user?.isConnected) {
    return (
      <div className="mx-auto mt-6 max-w-md rounded-xl border border-border-dark/50 bg-card-dark p-6 text-center md:mt-16 md:p-8">
        <h1 className="mb-3 text-2xl font-bold text-white">Connect your wallet</h1>
        <p className="mb-6 text-text-secondary-dark">
          See your sTFuel balance, redeem sTFuel, claim TFuel and manage your referral link.
        </p>
        <button type="button" onClick={openWalletModal} className="btn btn-tfuel w-full">
          Connect Wallet
        </button>
      </div>
    );
  }

  const fetchReferralAddress = async (tokenId: string) => {
    if (!tokenId) {
      setCurrentReferralAddress('');
      return;
    }

    setReferralAddressLoading(true);
    try {
      const address = await getReferralAddress(tokenId);
      if (address && address !== '0x0000000000000000000000000000000000000000') {
        setCurrentReferralAddress(address);
        setReferralAddress(address); // Pre-fill the input field
      } else {
        setCurrentReferralAddress('');
        setReferralAddress(''); // Clear the input field
      }
    } catch (error) {
      console.error('Error fetching referral address:', error);
      setCurrentReferralAddress('');
      setReferralAddress('');
    } finally {
      setReferralAddressLoading(false);
    }
  };

  // Amounts are compared in wei, because the formatted balances are rounded
  const validateRedeemAmount = (amount: string, direct = false) => {
    if (!amount || parseFloat(amount) <= 0) {
      return { isValid: true, error: '' };
    }

    const amountWei = parseTFuel(amount);
    if (amountWei > BigInt(blockchainBalance)) {
      return {
        isValid: false,
        error: `Insufficient balance. You have ${formatTFuelBigInt(blockchainBalance)} sTFuel`
      };
    }
    if (direct && amountWei > BigInt(maxDirectRedeemAmount)) {
      return {
        isValid: false,
        error: `Only ${formatTFuelBigInt(maxDirectRedeemAmount)} sTFuel can be directly redeemed right now`
      };
    }

    return { isValid: true, error: '' };
  };

  const handleSetReferral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNFT || !referralAddress) return;

    setReferralError(null);

    try {
      const result = await setReferralIdToAddress(selectedNFT, referralAddress);
      // Only set success message and clear input if transaction actually completed
      // (For WalletConnect, result will be non-null after transaction completes)
      // (For Magic wallet, result will be null and notification will be shown from handleTransactionConfirm)
      if (result !== null) {
        // Transaction completed (WalletConnect case)
        setReferralAddress('');
        // Refresh the current referral address after a delay to allow transaction to be indexed
        setTimeout(async () => {
          await fetchReferralAddress(selectedNFT);
        }, 2000);
      }
      // For Magic wallet, the notification will be shown from handleTransactionConfirm
      // and we'll handle clearing the input via useEffect watching transactionExecuting
    } catch (error: any) {
      setReferralError(error.message || 'Failed to set referral address');
    }
  };

  const handleMaxNormalRedeem = () => {
    setNormalRedeemAmount(ethers.formatEther(blockchainBalance));
  };

  const handleMaxDirectRedeem = () => {
    const balance = BigInt(blockchainBalance);
    const limit = BigInt(maxDirectRedeemAmount);
    setDirectRedeemAmount(ethers.formatEther(balance < limit ? balance : limit));
  };

  const handleNormalRedeem = async () => {
    if (!normalRedeemAmount || parseFloat(normalRedeemAmount) <= 0) {
      setRedeemError('Please enter a valid amount');
      return;
    }

    const validation = validateRedeemAmount(normalRedeemAmount);
    if (!validation.isValid) {
      setRedeemError(validation.error);
      return;
    }

    setRedeemError(null);

    try {
      const amount = parseTFuel(normalRedeemAmount);
      await burn(amount.toString());
      // Amount will be cleared by useEffect when transaction completes
    } catch (error: any) {
      setRedeemError(error.message || 'Redemption failed');
      setWasRedeeming(false); // Reset if error occurs before execution starts
    }
  };

  const handleDirectRedeem = async () => {
    if (!directRedeemAmount || parseFloat(directRedeemAmount) <= 0) {
      setRedeemError('Please enter a valid amount');
      return;
    }

    const validation = validateRedeemAmount(directRedeemAmount, true);
    if (!validation.isValid) {
      setRedeemError(validation.error);
      return;
    }

    setRedeemError(null);

    try {
      const amount = parseTFuel(directRedeemAmount);
      const fee = calculateDirectRedeemFee(directRedeemAmount);
      const outputAmount = calculateDirectRedeemOutput(directRedeemAmount);
      await burnAndRedeemDirect(amount.toString(), fee, outputAmount);
      // Amount will be cleared by useEffect when transaction completes
    } catch (error: any) {
      setRedeemError(error.message || 'Redemption failed');
      setWasRedeeming(false); // Reset if error occurs before execution starts
    }
  };

  const calculateDirectRedeemFee = (amount: string) => {
    if (!amount || parseFloat(amount) <= 0) return '0';
    const amountFloat = parseFloat(amount);
    const fee = (amountFloat * directRedeemFee) / 10000;
    return fee.toString();
  };

  const calculateDirectRedeemOutput = (amount: string) => {
    if (!amount || parseFloat(amount) <= 0) return '0';
    const netAmount = parseFloat(amount) * (1 - directRedeemFee / 10000);
    const outputAmount = netAmount * pps;
    return outputAmount.toString();
  };

  const calculateNormalRedeemFee = (amount: string) => {
    if (!amount || parseFloat(amount) <= 0) return '0';
    const tfuelAmount = parseFloat(amount) * pps;
    // Calculate fee (keeper tip)
    let fee = (tfuelAmount * keeperTipBps) / 10000;
    // Cap at keeperTipMax if set
    if (keeperTipMax && parseFloat(keeperTipMax) > 0) {
      const maxTip = parseFloat(keeperTipMax);
      if (fee > maxTip) fee = maxTip;
    }
    const stfuelFee = pps > 0 ? fee / pps : 0;
    return stfuelFee.toString();
  };

  const calculateNormalRedeemOutput = (amount: string) => {
    if (!amount || parseFloat(amount) <= 0) return '0';
    // Convert sTFuel to TFuel
    const tfuelAmount = parseFloat(amount) * pps;
    // Calculate fee
    let fee = (tfuelAmount * keeperTipBps) / 10000;
    // Cap at keeperTipMax if set
    if (keeperTipMax && parseFloat(keeperTipMax) > 0) {
      const maxTip = parseFloat(keeperTipMax);
      if (fee > maxTip) fee = maxTip;
    }
    // Net amount user receives
    const netAmount = tfuelAmount - fee;
    return netAmount.toString();
  };

  const userAmount = (wei?: string) => (userInfo ? formatNumber(parseFloat(formatTFuelBigInt(wei || '0'))) : '–');
  const statsLoading = userLoading && !userInfo;
  const hasCredits = Boolean(userInfo) && BigInt(userInfo.creditsAvailable || '0') > BigInt(0);
  const directUnavailable = BigInt(maxDirectRedeemAmount) === BigInt(0);
  const normalValidation = validateRedeemAmount(normalRedeemAmount);
  const directValidation = validateRedeemAmount(directRedeemAmount, true);
  const balanceHint = balanceLoading ? undefined : `Balance: ${formatNumber(parseFloat(formatTFuelBigInt(blockchainBalance)))}`;

  const handleClaim = async () => {
    setRedeemError(null);
    try {
      await claimTFuel();
    } catch (error: any) {
      setRedeemError(error.message || 'Failed to claim credits');
    }
  };

  const copyReferralLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}?referralID=${selectedNFT}`);
      setCopyFeedback('Copied!');
    } catch {
      setCopyFeedback('Failed to copy');
    }
    setTimeout(() => setCopyFeedback(''), 2000);
  };

  return (
    <div className="space-y-8 md:space-y-10">
      <h1 className="text-2xl font-bold text-white md:text-3xl">My Wallet</h1>

      {/* Claimable credits come first, because they are waiting for the user */}
      {hasCredits && (
        <section className="flex flex-col gap-4 rounded-xl border border-tfuel/60 bg-card-dark p-4 sm:flex-row sm:items-center sm:justify-between md:p-6">
          <div>
            <h2 className="text-lg font-bold text-white">{userAmount(userInfo.creditsAvailable)} TFuel ready to claim</h2>
            <p className="text-sm text-text-secondary-dark">Your redemption is complete. Claim it to move the TFuel to your wallet.</p>
          </div>
          <button type="button" onClick={handleClaim} disabled={claimLoading || contractLoading} className="btn btn-tfuel shrink-0">
            {claimLoading ? 'Claiming...' : 'Claim TFuel'}
          </button>
        </section>
      )}

      {/* User Stats Overview */}
      <section className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-5">
        <StatsCard
          className="col-span-2"
          label="sTFuel Balance"
          loading={balanceLoading}
          value={formatNumber(parseFloat(formatTFuelBigInt(blockchainBalance)))}
          subtitle={pps > 0 ? `Worth ${formatNumber(parseFloat(ethers.formatEther(blockchainBalance)) * pps)} TFuel` : undefined}
          color="tfuel"
        />
        <StatsCard label="Deposited" loading={statsLoading} value={userAmount(userInfo?.totalDeposited)} subtitle="TFuel, lifetime" />
        <StatsCard label="Withdrawn" loading={statsLoading} value={userAmount(userInfo?.totalWithdrawn)} subtitle="TFuel, lifetime" />
        <StatsCard label="Minted" loading={statsLoading} value={userAmount(userInfo?.totalMinted)} subtitle="sTFuel, lifetime" />
        <StatsCard label="Burned" loading={statsLoading} value={userAmount(userInfo?.totalBurned)} subtitle="sTFuel, lifetime" />
        <StatsCard label="Keeper Fees" loading={statsLoading} value={userAmount(userInfo?.totalKeeperFeesEarned)} subtitle="TFuel earned" color="secondary" />
        <StatsCard label="Referral Fees" loading={statsLoading} value={userAmount(userInfo?.totalReferralFeesEarned)} subtitle="sTFuel earned" color="theta" />
        <StatsCard
          label="Fees Paid"
          loading={statsLoading}
          value={userAmount(userInfo && (BigInt(userInfo.totalEnteringFeesPaid || '0') + BigInt(userInfo.totalExitFeesPaid || '0')).toString())}
          subtitle="TFuel, lifetime"
        />
        <StatsCard label="Credits" loading={statsLoading} value={userAmount(userInfo?.creditsAvailable)} subtitle="TFuel to claim" />
      </section>

      {/* Error Handling */}
      {(userError || redemptionError) && (
        <section>
          <div className="bg-red-500/10 border border-red-500/20 rounded-xl p-4">
            <h3 className="text-lg font-semibold text-red-400 mb-2">Error Loading Data</h3>
            {userError && (
              <p className="text-red-400 text-sm mb-2">
                User data: {userError.message}
              </p>
            )}
            {redemptionError && (
              <p className="text-red-400 text-sm">
                Redemption data: {redemptionError.message}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Redeem Section */}
      <section>
        <h2 className="text-xl font-bold text-white md:text-2xl">Redeem sTFuel</h2>
        <p className="mb-4 mt-1 text-sm text-text-secondary-dark">
          {pps > 0 && <>1 sTFuel is currently worth {pps.toFixed(6)} TFuel. </>}
          The contract sends TFuel as an internal transfer, so it may not show in your wallet&apos;s transaction list. Check your TFuel balance instead.
        </p>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-6">
          {/* Normal Redeem */}
          <div className="flex flex-col gap-4 rounded-xl border border-border-dark/50 bg-card-dark p-4 md:p-6">
            <div>
              <h3 className="text-lg font-semibold text-white">Normal Redeem</h3>
              <p className="mt-1 text-sm text-text-secondary-dark">
                Lowest fee ({keeperTipBps / 100}%). Burn sTFuel and wait 28,800 blocks (~60 hours) for your TFuel.
              </p>
            </div>
            <AmountInput
              id="normal-redeem-amount"
              label="sTFuel amount"
              hint={balanceHint}
              value={normalRedeemAmount}
              onChange={setNormalRedeemAmount}
              onMax={handleMaxNormalRedeem}
              maxDisabled={balanceLoading}
              error={normalValidation.error}
            />
            {parseFloat(normalRedeemAmount) > 0 && (
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-text-secondary-dark">Fee ({keeperTipBps / 100}%)</dt>
                  <dd className="text-white">{formatTFuel(calculateNormalRedeemFee(normalRedeemAmount))} sTFuel</dd>
                </div>
                <div className="flex justify-between gap-4 font-semibold">
                  <dt className="text-text-secondary-dark">You will receive</dt>
                  <dd className="text-white">{formatTFuel(calculateNormalRedeemOutput(normalRedeemAmount))} TFuel</dd>
                </div>
              </dl>
            )}
            <button
              type="button"
              onClick={handleNormalRedeem}
              disabled={redeemLoading || !(parseFloat(normalRedeemAmount) > 0) || !normalValidation.isValid}
              className="btn btn-tfuel mt-auto w-full"
            >
              {isTransactionExecuting('burn') ? 'Redeeming...' : 'Redeem sTFuel'}
            </button>
          </div>

          {/* Direct Redeem */}
          <div className="flex flex-col gap-4 rounded-xl border border-border-dark/50 bg-card-dark p-4 md:p-6">
            <div>
              <h3 className="text-lg font-semibold text-white">Direct Redeem</h3>
              <p className="mt-1 text-sm text-text-secondary-dark">
                Get TFuel immediately with a higher fee ({directRedeemFee / 100}%). Currently {formatNumber(parseFloat(formatTFuelBigInt(maxDirectRedeemAmount)))} sTFuel can be directly redeemed.
              </p>
            </div>
            {directUnavailable ? (
              <p className="rounded-lg border border-yellow-500/20 bg-yellow-500/10 p-3 text-sm text-yellow-400">
                Direct redeem is not available right now. Use normal redeem, or try again later.
              </p>
            ) : (
              <AmountInput
                id="direct-redeem-amount"
                label="sTFuel amount"
                hint={balanceHint}
                value={directRedeemAmount}
                onChange={setDirectRedeemAmount}
                onMax={handleMaxDirectRedeem}
                maxDisabled={balanceLoading}
                error={directValidation.error}
              />
            )}
            {parseFloat(directRedeemAmount) > 0 && (
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-4">
                  <dt className="text-text-secondary-dark">Fee ({directRedeemFee / 100}%)</dt>
                  <dd className="text-white">{formatTFuel(calculateDirectRedeemFee(directRedeemAmount))} sTFuel</dd>
                </div>
                <div className="flex justify-between gap-4 font-semibold">
                  <dt className="text-text-secondary-dark">You will receive</dt>
                  <dd className="text-white">{formatTFuel(calculateDirectRedeemOutput(directRedeemAmount))} TFuel</dd>
                </div>
              </dl>
            )}
            <button
              type="button"
              onClick={handleDirectRedeem}
              disabled={redeemLoading || directUnavailable || !(parseFloat(directRedeemAmount) > 0) || !directValidation.isValid}
              className="btn btn-theta mt-auto w-full"
            >
              {isTransactionExecuting('burnAndRedeemDirect') ? 'Redeeming...' : 'Direct Redeem'}
            </button>
          </div>
        </div>

        {redeemError && (
          <div role="alert" className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400">
            {redeemError}
          </div>
        )}
      </section>

      {/* Redemption Queue */}
      <section>
        <h2 className="mb-4 text-xl font-bold text-white md:text-2xl">Redemption Queue</h2>
        <div className="overflow-hidden rounded-xl border border-border-dark/50 bg-card-dark">
          <DataTable
            rows={redemptionQueue}
            rowKey={(item: any) => item.id}
            loading={redemptionLoading}
            empty="You have no redemption requests."
            columns={[
              { header: 'sTFuel Burned', cell: (item) => formatNumber(parseFloat(formatTFuelBigInt(item.stfuelAmountBurned))) },
              { header: 'TFuel Expected', cell: (item) => formatNumber(parseFloat(formatTFuelBigInt(item.tfuelAmountExpected))) },
              { header: 'Request Time', cell: (item) => formatDate(item.requestTimestamp) },
              { header: 'Unlock Block', cell: (item) => item.unlockBlockNumber },
              {
                header: 'Status',
                cell: (item) => (
                  <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold capitalize ${
                    item.status === 'credited'
                      ? 'bg-green-500/20 text-green-400'
                      : item.status === 'pending'
                        ? 'bg-yellow-500/20 text-yellow-400'
                        : 'bg-gray-500/20 text-gray-400'
                  }`}>
                    {item.status}
                  </span>
                ),
              },
            ]}
          />
        </div>
      </section>

      {/* Referral Management */}
      <section>
        <h2 className="mb-1 text-xl font-bold text-white md:text-2xl">Referral Management</h2>
        <span className="text-text-secondary-dark text-sm">
          Owning an NFT enables you to create your own referral link, and earning <span className="text-secondary-color font-semibold">20% of the fee</span> paid by the minter! <span className="text-theta-color font-semibold">Spread the word and earn!</span>
        </span>
        <div className="bg-card-dark border border-border-dark/50 rounded-xl p-4 md:p-6 mt-4">
          {ownedNFTs.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-text-secondary-dark mb-4">You don't own any referral NFTs.</p>
              <a
                href="https://opentheta.io"
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-theta"
              >
                Get Your Referral NFT
              </a>
            </div>
          ) : (
            <form onSubmit={handleSetReferral} className="space-y-4">
              <div>
                <label htmlFor="referral-nft" className="block text-sm font-medium text-text-secondary-dark mb-2">
                  Select Referral NFT
                </label>
                <select
                  id="referral-nft"
                  value={selectedNFT}
                  onChange={(e) => setSelectedNFT(e.target.value)}
                  className="field"
                  required
                >
                  <option value="">Choose an NFT</option>
                  {ownedNFTs.map((tokenId) => (
                    <option key={tokenId} value={tokenId}>
                      NFT #{tokenId}
                    </option>
                  ))}
                </select>
              </div>

              {/* Current Referral Address Display */}
              {selectedNFT && (
                <div className="bg-background-dark/50 border border-border-dark/50 rounded-lg p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-text-secondary-dark">
                      Current Referral Address for NFT #{selectedNFT}:
                    </span>
                    {referralAddressLoading && (
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-tfuel-color"></div>
                    )}
                  </div>
                  {currentReferralAddress ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm text-white bg-background-dark px-2 py-1 rounded">
                          {formatAddress(currentReferralAddress)}
                        </span>
                        <span className="text-xs text-green-400">✓ Set</span>
                      </div>
                      <div>
                        <span className="text-xs text-text-secondary-dark">Referral link</span>
                        <div className="mt-1 flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate rounded-lg bg-background-dark px-3 py-3 font-mono text-xs text-tfuel">
                            {window.location.origin}?referralID={selectedNFT}
                          </span>
                          <button type="button" onClick={copyReferralLink} className="btn btn-quiet shrink-0 px-4 text-sm">
                            {copyFeedback || 'Copy'}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <span className="text-sm text-text-secondary-dark italic">
                      No referral address set
                    </span>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="referral-address" className="block text-sm font-medium text-text-secondary-dark mb-2">
                  Referral Address
                </label>
                <input
                  id="referral-address"
                  type="text"
                  value={referralAddress}
                  onChange={(e) => setReferralAddress(e.target.value)}
                  placeholder="0x..."
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="field font-mono"
                  required
                />
              </div>

              {referralError && (
                <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-400 text-sm">
                  {referralError}
                </div>
              )}


              <button
                type="submit"
                disabled={referralLoading || !selectedNFT || !referralAddress}
                className="btn btn-tfuel w-full"
              >
                {referralLoading ? 'Setting...' : 'Set Referral Address'}
              </button>
            </form>
          )}
        </div>
      </section>

      {/* Transaction Confirmation Modal */}
      {pendingTransaction && (
        <TransactionConfirmationModal
          isOpen={showConfirmation}
          onClose={handleTransactionCancel}
          onConfirm={handleTransactionConfirm}
          transactionDetails={pendingTransaction}
          loading={contractLoading}
        />
      )}
    </div>
  );
}
