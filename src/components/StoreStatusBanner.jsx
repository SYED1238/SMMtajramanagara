import React from 'react';
import { Zap, Clock, Wrench } from 'lucide-react';

export function StoreStatusBanner({
  statusMode,
  rushRemainingSeconds,
  pauseReason,
  closedInfo = null,
}) {
  const isMaintenance = statusMode === 'closed' && closedInfo?.closedMode === 'maintenance';
  if (isMaintenance) {
    const untilLabel = closedInfo?.openTimeStr || '12:30 PM';
    const clockStr = closedInfo?.clockStr || untilLabel;
    return (
      <div
        id="store-maintenance-banner"
        role="alert"
        aria-live="polite"
        className="store-maintenance-banner w-full shrink-0 px-4 py-2.5 border-b-2 border-[#F59E0B] bg-gradient-to-r from-[#1E130B] via-[#3A1D0D] to-[#1C110A] text-white shadow-md"
      >
        <div className="max-w-[1260px] mx-auto flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-[#F59E0B]/20 border border-[#FBBF24]/45 text-[#FBBF24]">
              <Wrench className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <span className="inline-block text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#FBBF24] text-[#1A1008] mb-0.5">
                Scheduled Maintenance
              </span>
              <p id="maintenance-banner-headline" className="text-[12px] md:text-[13.5px] font-extrabold text-[#FEF3C7] leading-tight">
                We are under maintenance — please do not order till {untilLabel}
              </p>
              <p id="maintenance-banner-sub" className="text-[10.5px] md:text-[11.5px] text-white/80 leading-snug">
                {closedInfo?.heroHintText || `You can browse our menu freely. Ordering resumes automatically at ${untilLabel} IST.`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 bg-black/45 px-3 py-1.5 rounded-full border border-[#FBBF24]/40">
            <Clock className="w-3.5 h-3.5 text-[#FBBF24]" />
            <span id="maintenance-banner-timer" className="text-[13px] font-black tabular-nums text-[#FBBF24]">
              {clockStr}
            </span>
            <span className="text-[9.5px] font-extrabold uppercase tracking-wider text-[#FDE68A]">
              RESUMES {untilLabel}
            </span>
          </div>
        </div>
      </div>
    );
  }

  // Unified closed showcase renders cleanly inside the Hero & Menu notice strip;
  // reserve the top sticky banner strictly for live Kitchen Rush countdowns & scheduled maintenance.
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
