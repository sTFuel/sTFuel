'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/components/icons';

interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  /** Blocks every way of closing, for example while a transaction is being signed */
  locked?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

/** A sheet at the bottom of the screen on phones and a centred dialog on larger screens. */
const Modal = ({ title, onClose, locked = false, footer, children }: ModalProps) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const lockedRef = useRef(locked);

  useEffect(() => {
    closeRef.current = onClose;
    lockedRef.current = locked;
  });

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !lockedRef.current) closeRef.current();
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !locked) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-md flex-col rounded-t-2xl border border-border-dark/50 bg-card-dark pb-[env(safe-area-inset-bottom)] outline-none sm:rounded-2xl sm:pb-0"
      >
        <div className="flex items-center justify-between gap-4 py-3 pl-5 pr-3">
          <h2 id="modal-title" className="text-xl font-bold text-white">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={locked}
            aria-label="Close"
            className="flex size-11 cursor-pointer items-center justify-center rounded-lg text-text-secondary-dark transition-colors hover:text-white disabled:opacity-50"
          >
            <CloseIcon />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-5">{children}</div>
        {footer && <div className="flex gap-3 border-t border-border-dark/50 p-5">{footer}</div>}
      </div>
    </div>,
    document.body
  );
};

export default Modal;
