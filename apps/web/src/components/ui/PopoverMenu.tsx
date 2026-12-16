import type { ReactNode } from 'react';

interface PopoverMenuProps {
  open: boolean;
  onClose: () => void;
  align?: 'left' | 'right';
  placement?: 'down' | 'up';
  widthClass?: string;
  className?: string;
  children: ReactNode;
}

export function PopoverMenu({
  open,
  onClose,
  align = 'right',
  placement = 'down',
  widthClass = 'w-60',
  className = '',
  children,
}: PopoverMenuProps) {
  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div
        className={`absolute z-40 ${
          placement === 'up' ? 'bottom-full mb-2' : 'top-full mt-2'
        } ${align === 'right' ? 'right-0' : 'left-0'} ${widthClass} max-w-[calc(100vw-24px)] overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1.5 ${className}`}
        style={{ boxShadow: 'var(--shadow-modal)' }}
      >
        {children}
      </div>
    </>
  );
}

interface MenuItemProps {
  icon?: ReactNode;
  label: string;
  hint?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export function MenuItem({
  icon,
  label,
  hint,
  active = false,
  danger = false,
  disabled = false,
  onClick,
}: MenuItemProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-[13px] font-medium transition-colors disabled:opacity-40 ${
        danger
          ? 'text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)]'
          : active
            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {icon && (
        <span
          className={`flex h-4 w-4 shrink-0 items-center justify-center ${
            danger ? 'text-[var(--accent-danger)]' : 'text-[var(--text-secondary)]'
          }`}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && (
        <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
          {hint}
        </span>
      )}
    </button>
  );
}

export function MenuDivider() {
  return <div className="my-1 h-px bg-[var(--border-hairline)]" />;
}

export function MenuSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-[0.02em] text-[var(--text-muted)]">
      {children}
    </div>
  );
}
