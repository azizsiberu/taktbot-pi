import type { ReactNode } from 'react';
import { motion } from 'motion/react';

interface SheetProps {
  open: boolean;
  onClose?: () => void;
  side?: 'left' | 'right';
  widthClass?: string;
  children: ReactNode;
  ariaLabel?: string;
}

export function Sheet({
  open,
  onClose,
  side = 'right',
  widthClass = 'w-[320px] max-w-[90vw]',
  children,
  ariaLabel,
}: SheetProps) {
  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-40 flex ${side === 'left' ? 'justify-start' : 'justify-end'}`}
    >
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.16 }}
        onClick={onClose}
        className="fixed inset-0 bg-[var(--overlay-backdrop)]"
      />
      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        initial={{ x: side === 'left' ? '-100%' : '100%' }}
        animate={{ x: 0 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className={`relative z-10 h-full ${widthClass} shadow-2xl ${
          side === 'left'
            ? 'border-r border-[var(--border-strong)]'
            : 'border-l border-[var(--border-strong)]'
        }`}
      >
        {children}
      </motion.aside>
    </div>
  );
}
