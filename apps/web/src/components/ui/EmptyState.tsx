import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-6 text-center ${className}`}
    >
      {icon && (
        <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bg-panel)] text-[var(--text-secondary)]">
          {icon}
        </div>
      )}
      <p className="text-[13px] font-semibold text-[var(--text-primary)]">{title}</p>
      {description && (
        <p className="mt-1 text-[12px] leading-[1.5] text-[var(--text-secondary)]">
          {description}
        </p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
