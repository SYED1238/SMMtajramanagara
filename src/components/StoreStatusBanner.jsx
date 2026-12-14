import React from 'react';
import { Zap, Clock } from 'lucide-react';

export function StoreStatusBanner({
  statusMode,
  rushRemainingSeconds,
  pauseReason,
}) {
  // Unified closed showcase renders cleanly inside the Hero & Menu notice strip;
  // reserve the top sticky banner strictly for live Kitchen Rush countdowns.
  if (statusMode !== 'rush') return null;

  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;
  const clockStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  return (
    <div
      id="store-rush-banner"
      role="status"
      aria-live="polite"
      className="w-full shrink-0 px-4 py-2 border-b transition-colors bg-[#3D1D12] text-[#FFF7ED] border-[#F59E0B]/30"
    >
      <div className="max-w-[1260px] mx-auto flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 bg-[#F59E0B]/20 text-[#FBBF24]">
            <Zap className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <p className="text-[11.5px] md:text-[12.5px] font-extrabold leading-tight truncate">
              High Kitchen Rush in Progress!
            </p>
            <p className="text-[10px] md:text-[11px] opacity-85 truncate">
              {pauseReason || 'Orders paused briefly so our chefs maintain peak freshness. Resuming shortly:'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 bg-black/25 px-2.5 py-1 rounded-full border border-[#F59E0B]/30">
          <Clock className="w-3 h-3 text-[#FBBF24]" />
          <span className="text-[12px] font-black tabular-nums text-[#FDE68A]">{clockStr}</span>
          <span className="hidden sm:inline text-[9px] font-bold uppercase tracking-wider text-white/75">
            Resume
          </span>
        </div>
      </div>
    </div>
  );
}
