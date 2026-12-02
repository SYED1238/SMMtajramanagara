import React from 'react';
import { MapPin } from 'lucide-react';

export function BrandLogo({ addressLabel, mapUrl }) {
  return (
    <div className="flex items-center gap-2.5 select-none shrink-0">
      <span className="w-9 h-9 md:w-10 md:h-10 rounded-full bg-[var(--taj-plum)] border border-[var(--taj-coral)]/40 shadow-sm flex items-center justify-center shrink-0 relative overflow-hidden">
        <span className="font-editorial italic font-bold text-[18px] md:text-[19px] text-[var(--taj-coral)] leading-none">
          T
        </span>
        <span className="absolute bottom-1 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--taj-coral)]" />
      </span>

      <div className="flex flex-col leading-none shrink-0">
        <div className="flex items-baseline gap-1">
          <span className="text-[15px] md:text-[17px] font-extrabold tracking-tight text-[var(--taj-ink)] whitespace-nowrap">
            SMM
          </span>
          <span className="font-editorial italic font-bold text-[17px] md:text-[19px] text-[var(--taj-coral)] whitespace-nowrap">
            Taj
          </span>
        </div>

        {addressLabel && (
          <a
            href={mapUrl || '#'}
            target={mapUrl ? '_blank' : undefined}
            rel={mapUrl ? 'noopener noreferrer' : undefined}
            onClick={(e) => {
              if (!mapUrl) e.preventDefault();
              e.stopPropagation();
            }}
            title={`${addressLabel} • Open in Maps`}
            className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--taj-ink-muted)] hover:text-[var(--taj-coral)] transition max-w-[145px] sm:max-w-[175px] truncate"
          >
            <MapPin className="w-2.5 h-2.5 text-[var(--taj-coral)] shrink-0" />
            <span className="truncate">{addressLabel}</span>
          </a>
        )}
      </div>
    </div>
  );
}
