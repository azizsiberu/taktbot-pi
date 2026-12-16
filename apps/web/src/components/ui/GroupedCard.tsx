import type { ReactNode } from 'react';

export function GroupedCard({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] ${className}`}
    >
      {children}
    </div>
  );
}

interface GroupedRowProps {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  onClick?: () => void;
  className?: string;
}

export function GroupedRow({
  icon,
  title,
  subtitle,
  trailing,
  onClick,
  className = '',
}: GroupedRowProps) {
  const content = (
    <>
      {icon && (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-[var(--text-primary)]">
          {title}
        </span>
        {subtitle && (
          <span className="mt-0.5 block truncate text-[12px] text-[var(--text-secondary)]">
            {subtitle}
          </span>
        )}
      </span>
      {trailing && <span className="shrink-0">{trailing}</span>}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-[var(--bg-hover)] ${className}`}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={`flex w-full items-center gap-3 px-3.5 py-3 ${className}`}>{content}</div>
  );
}
