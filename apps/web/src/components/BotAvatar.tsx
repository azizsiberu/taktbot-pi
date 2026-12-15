interface BotAvatarProps {
  id?: string;
  name?: string;
  color?: string;
  size?: number;
  isChief?: boolean;
  isGroup?: boolean;
  className?: string;
}

function getInitial(name?: string, id?: string): string {
  const cleaned = (name || id || 'B').replace(/^@+/, '').replace(/^bot_/, '').trim();
  return (cleaned[0] || 'B').toUpperCase();
}

/**
 * Takt Bot Avatars - Circular tinted badges with authentic Takt / Material 3 geometric marks.
 * Adapts cleanly to both Dark and Light themes while preserving custom bot colors and monograms.
 */
export function BotAvatar({
  id = 'bot',
  name,
  color = '#5B8DEF',
  size = 36,
  isChief = false,
  isGroup = false,
  className = '',
}: BotAvatarProps) {
  // Chief of Staff: Circular badge with 4-color quad ring + 4-point star
  if (isChief) {
    return (
      <div
        className={`relative inline-flex shrink-0 items-center justify-center rounded-full ${className}`}
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <circle cx="24" cy="24" r="20" fill="var(--bg-elevated)" />
          {/* 4-color quad arc */}
          <path
            d="M24 4.5 A19.5 19.5 0 0 1 43.5 24"
            stroke="#4285F4"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <path
            d="M43.5 24 A19.5 19.5 0 0 1 24 43.5"
            stroke="#34A853"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <path
            d="M24 43.5 A19.5 19.5 0 0 1 4.5 24"
            stroke="#FBBC04"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <path
            d="M4.5 24 A19.5 19.5 0 0 1 24 4.5"
            stroke="#EA4335"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          {/* Crisp 4-point geometric star */}
          <path
            d="M24 12.5C24.7 19.1 28.9 23.3 35.5 24C28.9 24.7 24.7 28.9 24 35.5C23.3 28.9 19.1 24.7 12.5 24C19.1 23.3 23.3 19.1 24 12.5Z"
            fill="var(--text-primary)"
          />
        </svg>
      </div>
    );
  }

  // Group room: Dual overlapping rounded tiles with 3-dot orchestration mark
  if (isGroup) {
    return (
      <div
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <rect x="4" y="6" width="26" height="26" rx="9" fill={color} fillOpacity="0.22" />
          <rect
            x="4"
            y="6"
            width="26"
            height="26"
            rx="9"
            stroke={color}
            strokeWidth="1.8"
            strokeOpacity="0.65"
          />
          <rect x="17" y="15" width="27" height="27" rx="10" fill={color} />
          <rect
            x="17"
            y="15"
            width="27"
            height="27"
            rx="10"
            stroke="var(--bg-panel)"
            strokeWidth="2.4"
          />
          <circle cx="25.5" cy="28.5" r="2.2" fill="#FFFFFF" />
          <circle cx="30.5" cy="28.5" r="2.2" fill="#FFFFFF" />
          <circle cx="35.5" cy="28.5" r="2.2" fill="#FFFFFF" />
        </svg>
      </div>
    );
  }

  // Specialist & custom bots: Circular tinted ring badge with bold monogram
  const initial = getInitial(name, id);
  const fontSize = Math.max(11, Math.round(size * 0.44));

  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-display font-bold select-none ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: `${color}22`,
        border: `1.5px solid ${color}66`,
        color,
        fontSize,
        lineHeight: 1,
      }}
      aria-hidden="true"
    >
      {initial}
    </div>
  );
}
