'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DocumentIcon, HomeIcon, StatsIcon, WalletIcon } from '@/components/icons';

const navItems = [
  { href: '/', label: 'Home', Icon: HomeIcon },
  { href: '/stats', label: 'Stats', Icon: StatsIcon },
  { href: '/whitepaper', label: 'Whitepaper', Icon: DocumentIcon },
  { href: '/wallet', label: 'Wallet', Icon: WalletIcon },
];

const MobileNavBar = () => {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-50 flex h-[var(--mobile-nav-height)] border-t border-border-dark/50 bg-background-dark pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      {navItems.map(({ href, label, Icon }) => {
        const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium transition-colors ${
              active ? 'text-tfuel' : 'text-text-secondary-dark'
            }`}
          >
            <Icon />
            {label}
          </Link>
        );
      })}
    </nav>
  );
};

export default MobileNavBar;
