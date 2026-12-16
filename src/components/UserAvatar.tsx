import React, { useEffect, useState } from 'react';

interface UserAvatarProps {
  src: string | null | undefined;
  name: string;
  initials: string;
  className?: string;
  fallbackClassName?: string;
  title?: string;
  decorative?: boolean;
}

/**
 * Shared profile avatar with graceful fallback to user initials.
 * Prevents broken image icons and infinite reload loops if an asset fails.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  src,
  name,
  initials,
  className = 'h-8 w-8 rounded-full border border-[var(--color-border)] object-cover',
  fallbackClassName = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-accent-tint)] text-[12px] font-semibold text-[var(--color-text-primary)]',
  title,
  decorative = false,
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (failedSrc && src !== failedSrc) {
      setFailedSrc(null);
    }
  }, [src, failedSrc]);

  const canRenderImage = Boolean(src) && src !== failedSrc;

  if (canRenderImage && src) {
    return (
      <img
        src={src}
        alt={decorative ? '' : name}
        aria-hidden={decorative ? true : undefined}
        title={title}
        onError={() => setFailedSrc(src)}
        className={`shrink-0 rounded-full object-cover ${className}`.trim()}
      />
    );
  }

  return (
    <span
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative ? true : undefined}
      title={title}
      className={fallbackClassName}
    >
      {initials}
    </span>
  );
};
