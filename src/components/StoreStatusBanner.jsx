import React from 'react';
import { Zap, Moon, Clock } from 'lucide-react';

/**
 * Savera Paradise-style Store Rush & Kitchen Closed top alert banner (#store-rush-banner).
 * Automatically hides when store is open and normal; shows live ticking countdown in rush mode.
 */
export function StoreStatusBanner({ statusMode, rushRemainingSeconds, openTime, closeTime }) {
  if (statusMode === 'open') return null;

  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;
  const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  const isRush = statusMode === 'rush';

  return (
    <div
      id="store-rush-banner"
      role="status"
      aria-live="polite"
      className={`w-full shrink-0 px-4 py-2 border-b transition-colors ${
        isRush
          ? 'bg-[#3D1D12] text-[#FFF7ED] border-[#F59E0B]/30'
          : 'bg-[#1D1824] text-[#F5F3FF] border-white/10'
      }`}
    >
      <div className="max-w-[1260px] mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
              isRush ? 'bg-[#F59E0B]/20 text-[#FBBF24]' : 'bg-white/10 text-[#C4B5FD]'
            }`}
          >
            {isRush ? <Zap className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </span>
          <div className="min-w-0">
            <p className="text-[11.5px] md:text-[12.5px] font-extrabold leading-tight truncate">
              {isRush ? 'High Kitchen Rush in Progress!' : 'Kitchen Temporarily Closed • Browsing Only'}
            </p>
            <p className="text-[10px] md:text-[11px] opacity-85 truncate">
              {isRush
                ? 'Orders paused briefly so our chefs maintain peak freshness. Resuming shortly:'
                : `Schedule: ${openTime} – ${closeTime}. Your basket stays saved until reopen.`}
            </p>
          </div>
        </div>

        {isRush ? (
          <div className="flex items-center gap-2 shrink-0 bg-black/25 px-2.5 py-1 rounded-full border border-[#F59E0B]/30">
            <Clock className="w-3 h-3 text-[#FBBF24]" />
            <span className="text-[12px] font-black tabular-nums text-[#FDE68A]">{clockStr}</span>
            <span className="hidden sm:inline text-[9px] font-bold uppercase tracking-wider text-white/75">
              Resume
            </span>
          </div>
        ) : (
          <span className="shrink-0 text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full bg-white/10">
            Opens {openTime}
          </span>
        )}
      </div>
    </div>
  );
}
