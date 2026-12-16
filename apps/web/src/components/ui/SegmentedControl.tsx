import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (id: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  className = '',
}: SegmentedControlProps<T>) {
  return (
    <div
      className={`grid gap-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 ${className}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`flex items-center justify-center gap-1 rounded-[7px] font-medium transition-colors ${
              size === 'sm' ? 'py-1.5 text-[11.5px]' : 'py-2 text-[12.5px]'
            } ${
              active
                ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {opt.icon}
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
