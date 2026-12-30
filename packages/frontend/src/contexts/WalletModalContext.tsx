'use client';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import WalletModal from '@/components/WalletModal';

const WalletModalContext = createContext<() => void>(() => {});

/** Returns a function that opens the connect wallet dialog, from any page. */
export const useOpenWalletModal = () => useContext(WalletModalContext);

export const WalletModalProvider = ({ children }: { children: ReactNode }) => {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);

  return (
    <WalletModalContext.Provider value={open}>
      {children}
      {isOpen && <WalletModal onClose={close} />}
    </WalletModalContext.Provider>
  );
};
