import React, { useEffect, useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { sanitizeHrefOrSrc } from '../../securityUtils';

export function DishImage({
  src = '',
  alt = 'Menu item',
  tint = 'var(--taj-surface-soft)',
  emoji = '',
  className = 'w-full h-full object-cover',
  placeholderClassName = '',
  iconClassName = 'w-6 h-6 text-[var(--taj-ink-muted)]/60',
  showLabel = false,
  labelText = 'Photo coming soon',
  loading = 'lazy',
}) {
  const cleanSrc = sanitizeHrefOrSrc(String(src || ''), '', { allowDataImage: true });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [cleanSrc]);

  if (cleanSrc && !failed) {
    return (
      <img
        src={cleanSrc}
        alt={alt}
        loading={loading}
        onError={() => setFailed(true)}
        className={className}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label={`${alt} image placeholder`}
      style={{ backgroundColor: tint || 'var(--taj-surface-soft)' }}
      className={`w-full h-full flex flex-col items-center justify-center gap-1 select-none ${placeholderClassName}`}
    >
      {emoji ? (
        <span className="text-[24px] leading-none" aria-hidden="true">
          {emoji}
        </span>
      ) : (
        <UtensilsCrossed className={iconClassName} aria-hidden="true" />
      )}
      {showLabel && (
        <span className="text-[9.5px] font-bold tracking-wide text-[var(--taj-ink-muted)]/80 px-2 text-center">
          {labelText}
        </span>
      )}
    </div>
  );
}
