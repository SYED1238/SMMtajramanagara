import React from 'react';
import { MapPin } from 'lucide-react';
import { applyImageFallback } from '../services/dataService';
import { sanitizeHrefOrSrc } from '../../securityUtils';

export function BrandLogo({ addressLabel, mapUrl, logoImage = '/images/taj-logo.png' }) {
  const safeLogoSrc = sanitizeHrefOrSrc(logoImage, '/images/taj-logo.png', { allowDataImage: true });
  const safeMapUrl = mapUrl ? sanitizeHrefOrSrc(mapUrl, '') : '';
  return (
    <div className="flex items-center gap-2.5 select-none shrink-0">
      <span className="w-10 h-10 md:w-11 md:h-11 rounded-full bg-[#2B0E1A] border border-[#D4AA5E]/55 shadow-sm flex items-center justify-center shrink-0 p-1 overflow-hidden">
        <img
          src={safeLogoSrc}
          alt="SMM Taj Imperia Logo"
          onError={(e) => applyImageFallback(e, '/images/taj-logo.png')}
          className="w-full h-full object-contain"
          loading="eager"
          decoding="async"
        />
      </span>

      <div className="flex flex-col leading-none shrink-0">
        <div className="flex items-baseline gap-1">
          <span className="text-[13.5px] sm:text-[15px] lg:text-[17px] font-extrabold tracking-tight text-[var(--taj-ink)] whitespace-nowrap">
            SMM
          </span>
          <span className="font-editorial italic font-bold text-[15px] sm:text-[17px] lg:text-[18.5px] text-[var(--taj-coral)] whitespace-nowrap">
            Taj Imperia
          </span>
        </div>

        {addressLabel && (
          <a
            href={safeMapUrl || '#'}
            target={safeMapUrl ? '_blank' : undefined}
            rel={safeMapUrl ? 'noopener noreferrer' : undefined}
            onClick={(e) => {
              if (!safeMapUrl) e.preventDefault();
              e.stopPropagation();
            }}
            title={`${addressLabel} • Open in Maps`}
            className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--taj-ink-muted)] hover:text-[var(--taj-coral)] transition max-w-[120px] lg:max-w-[175px] truncate"
          >
            <MapPin className="w-2.5 h-2.5 text-[var(--taj-coral)] shrink-0" />
            <span className="truncate">{addressLabel}</span>
          </a>
        )}
      </div>
    </div>
  );
}
