'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { formatAddress, formatTFuelBigInt, formatNumber } from '@/lib/formatters';
import { useState, useEffect } from 'react';
import { ChevronDownIcon } from '@/components/icons';
import { useOpenWalletModal } from '@/contexts/WalletModalContext';
import toast from 'react-hot-toast';
import { useContract } from '@/hooks/useContract';

const Header = () => {
  const pathname = usePathname();
  const { user, logout, getProvider } = useAuth();
  const { getBalance } = useContract();
  const openWalletModal = useOpenWalletModal();
  const [showBalanceDropdown, setShowBalanceDropdown] = useState(false);
  const [balances, setBalances] = useState({
    tfuel: '0',
    stfuel: '0'
  });
  const [loadingBalances, setLoadingBalances] = useState(false);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (showBalanceDropdown) {
        const target = event.target as Element;
        if (!target.closest('.balance-dropdown-container')) {
          setShowBalanceDropdown(false);
        }
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showBalanceDropdown]);

  // Fetch balances when dropdown opens
  const fetchBalances = async () => {
    if (!user?.address) return;
    
    setLoadingBalances(true);
    try {
      const provider = getProvider();
      if (!provider) return;

      // Get TFuel balance
      const tfuelBalance = await provider.getBalance(user.address);
      
      // Get sTFuel balance
      const stfuelBalance = await getBalance(user.address);
      
      setBalances({
        tfuel: tfuelBalance.toString(),
        stfuel: stfuelBalance?.toString() || '0'
      });
    } catch (error) {
      console.error('Error fetching balances:', error);
      setBalances({ tfuel: '0', stfuel: '0' });
    } finally {
      setLoadingBalances(false);
    }
  };

  const handleWalletClick = async () => {
    if (showBalanceDropdown) {
      setShowBalanceDropdown(false);
    } else {
      fetchBalances();
      setShowBalanceDropdown(true);
    }
  };

  const navItems = [
    { href: '/', label: 'Home' },
    { href: '/stats', label: 'Stats' },
    { href: '/whitepaper', label: 'White Paper' },
    ...(user?.isConnected ? [{ href: '/wallet', label: 'My Wallet' }] : []),
  ];

  const isActive = (href: string) => {
    if (href === '/') {
      return pathname === '/';
    }
    return pathname.startsWith(href);
  };

  const copyAddress = async () => {
    if (!user) return;
    try {
      await navigator.clipboard.writeText(user.address);
      toast.success('Address copied');
    } catch {
      toast.error('Could not copy the address');
    }
  };

  const balanceRows = [
    { label: 'TFuel', value: balances.tfuel, logo: '/tfuel-128.png' },
    { label: 'sTFuel', value: balances.stfuel, logo: '/logo-128.png' },
  ];

  return (
    <header className="sticky top-0 z-40 flex w-full justify-center bg-background-dark px-4 pt-[env(safe-area-inset-top)] sm:px-6 lg:px-8">
      <div className="border-theta-bottom flex w-full max-w-5xl items-center justify-between gap-3 lg:max-w-[60rem] whitespace-nowrap py-3 md:py-4">
        <div className="flex items-center gap-10 text-white">
          <Link href="/" className="flex items-center gap-3 transition-opacity hover:opacity-80">
            <img src="/logo-128.png" alt="" width={32} height={32} className="size-8" />
            <span className="text-xl font-bold">sTFuel</span>
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-6 md:flex">
            {navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive(item.href) ? 'page' : undefined}
                className={`text-base font-medium transition-colors ${
                  isActive(item.href)
                    ? 'text-tfuel-color hover:opacity-80'
                    : 'text-gray-color hover:text-tfuel'
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
        {user?.isConnected ? (
          <div className="relative balance-dropdown-container">
            <button
              type="button"
              onClick={handleWalletClick}
              aria-expanded={showBalanceDropdown}
              className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-border-dark/50 bg-card-dark px-3 transition-colors hover:border-border-dark"
              title="Show balances"
            >
              <span className="size-2 rounded-full bg-green-500" />
              <span className="text-sm font-medium text-white">{formatAddress(user.address)}</span>
              <ChevronDownIcon
                width={16}
                height={16}
                className={`text-text-secondary-dark transition-transform ${showBalanceDropdown ? 'rotate-180' : ''}`}
              />
            </button>

            {showBalanceDropdown && (
              <div className="balance-dropdown-enter absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border border-border-dark/50 bg-card-dark shadow-xl">
                <dl className="space-y-3 p-4 text-sm">
                  {balanceRows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between">
                      <dt className="flex items-center gap-2 text-text-secondary-dark">
                        <img src={row.logo} alt="" className="size-5" />
                        {row.label}
                      </dt>
                      <dd className="font-medium text-white">
                        {loadingBalances ? '...' : formatNumber(parseFloat(formatTFuelBigInt(row.value)))}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="flex border-t border-border-dark/50 text-sm">
                  <button
                    type="button"
                    onClick={copyAddress}
                    className="min-h-11 flex-1 cursor-pointer text-text-secondary-dark transition-colors hover:text-white"
                  >
                    Copy Address
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowBalanceDropdown(false);
                      logout();
                    }}
                    className="min-h-11 flex-1 cursor-pointer border-l border-border-dark/50 text-red-400 transition-colors hover:text-red-300"
                  >
                    Logout
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <button type="button" onClick={openWalletModal} className="btn btn-tfuel min-h-11 px-4 text-sm">
            Connect Wallet
          </button>
        )}
      </div>
    </header>
  );
};

export default Header;
