import React from 'react';
import { MapPin, Clock, Sparkles } from 'lucide-react';

export function StoreFooter({ selectedBranch, statusMode, openTime, closeTime, onNavigate }) {
  return (
    <footer className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-4 pb-8">
      <div className="taj-surface rounded-[24px] p-5 md:p-7 flex flex-col md:flex-row md:items-center md:justify-between gap-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[17px] font-extrabold text-[var(--taj-ink)]">SMM</span>
            <span className="font-editorial italic font-bold text-[19px] text-[var(--taj-coral)]">
              Taj Imperia
            </span>
            <span className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[10px] font-extrabold text-[var(--taj-ink)]">
              <Sparkles className="w-3 h-3 text-[var(--taj-coral)]" />
              {statusMode === 'open' ? 'Open Now' : statusMode === 'rush' ? 'High Rush' : 'Closed'}
            </span>
          </div>
          {selectedBranch.mapUrl ? (
            <a
              href={selectedBranch.mapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11.5px] text-[var(--taj-ink-muted)] hover:text-[var(--taj-pine)] flex items-center gap-1.5 transition"
            >
              <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
              <span>{selectedBranch.fullAddress || selectedBranch.label}</span>
            </a>
          ) : (
            <p className="text-[11.5px] text-[var(--taj-ink-muted)] flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
              <span>{selectedBranch.fullAddress || selectedBranch.label}</span>
            </p>
          )}
          <p className="text-[11px] text-[var(--taj-ink-muted)] flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-[var(--taj-pine)] shrink-0" />
            <span>
              Kitchen Hours: {openTime} – {closeTime}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { label: 'Explore Menu', tab: 'menu' },
            { label: 'Offers & Perks', tab: 'offers' },
            { label: 'My Profile', tab: 'profile' },
          ].map((item) => (
            <button
              key={item.tab}
              type="button"
              onClick={() => onNavigate(item.tab)}
              className="px-4 py-2 rounded-full taj-pill text-[11.5px] font-bold text-[var(--taj-ink)] hover:border-[var(--taj-pine)] cursor-pointer transition"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </footer>
  );
}
