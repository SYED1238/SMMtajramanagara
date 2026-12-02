import React, { useEffect, useState } from 'react';
import { ArrowUpRight, ArrowRight, Sparkles, Clock } from 'lucide-react';
import { HERO_SLIDES, HERO_METRICS } from '../data/tajData';

export function HeroBanner({
  statusMode,
  rushRemainingSeconds,
  openTime,
  closeTime,
  onOrderFeatured,
  onExploreMenu,
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % HERO_SLIDES.length);
    }, 5600);
    return () => clearInterval(id);
  }, [paused]);

  const slide = HERO_SLIDES[activeIndex];
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;

  const statusTag =
    statusMode === 'open'
      ? {
          dot: 'bg-[#22C55E]',
          text: `Open Now • ${openTime} – ${closeTime} • Delivery & Pickup`,
        }
      : statusMode === 'rush'
      ? {
          dot: 'bg-[#FBBF24]',
          text: `High Kitchen Rush • Resumes in ${mins}m ${String(secs).padStart(2, '0')}s`,
        }
      : {
          dot: 'bg-[#94A3B8]',
          text: `Kitchen Closed • Reopens ${openTime} • Browsing Only`,
        };

  return (
    <section
      className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-2 md:pt-4 pb-2"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {/* Combined Reference Image 2 Curved Plum Top + Reference Image 1 Editorial Serif/Sans Hero */}
      <div className="rounded-[26px] md:rounded-[32px] overflow-hidden taj-surface select-none">
        <div className="taj-hero-surface relative text-white px-4 pt-4 pb-10 md:px-10 md:pt-8 md:pb-14">
          <div className="grid grid-cols-12 gap-3 md:gap-8 items-center relative z-10">
            {/* Left Copy */}
            <div className="col-span-7 md:col-span-7 space-y-2 md:space-y-4">
              {/* Savera-style Live Working Status Bar */}
              <div
                id="restaurant-status-tag"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/12 backdrop-blur-md border border-white/15 text-[10px] md:text-[11.5px] font-bold text-white/95 max-w-full"
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${statusTag.dot} ${
                    statusMode === 'open' ? 'animate-pulse' : ''
                  }`}
                />
                <span className="truncate">{statusTag.text}</span>
              </div>

              {/* Image 1 Editorial Mixed Serif-Italic + Clean Sans Headline */}
              <h1 className="text-[25px] sm:text-[31px] md:text-[46px] lg:text-[54px] leading-[1.03] tracking-[-0.02em] font-bold text-white">
                <span className="font-editorial font-bold">{slide.line1} </span>
                <span className="font-editorial italic font-semibold text-[var(--taj-coral)]">
                  {slide.italicWord}
                </span>
                <span className="block">{slide.line2}</span>
                <span className="block">{slide.line3}</span>
              </h1>

              <p className="text-[11px] md:text-[14.5px] leading-relaxed text-white/80 max-w-[440px] line-clamp-2 md:line-clamp-none">
                {slide.subtitle}
              </p>

              {/* Image 1 Round Signature Arrow CTA + Secondary Menu Pill */}
              <div className="flex items-center gap-2.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => onOrderFeatured(slide.featuredItemId)}
                  aria-label="Order featured dish"
                  className="w-10 h-10 md:w-12 md:h-12 rounded-full bg-[var(--taj-coral)] hover:opacity-95 text-[var(--taj-plum-deep)] flex items-center justify-center shadow-[0_8px_20px_rgba(232,140,126,0.38)] transition transform hover:scale-105 active:scale-95 cursor-pointer shrink-0"
                >
                  <ArrowUpRight className="w-5 h-5 stroke-[2.4]" />
                </button>

                <button
                  type="button"
                  onClick={onExploreMenu}
                  className="inline-flex items-center gap-1.5 px-3.5 md:px-5 py-2 md:py-2.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/20 text-white text-[11.5px] md:text-[13px] font-bold transition cursor-pointer"
                >
                  <span>Explore Menu</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Right: Sculptural Studio Bowl Presentation with Image 2 Floating Pills */}
            <div className="col-span-5 md:col-span-5 flex flex-col items-center justify-center relative">
              <div className="relative w-[132px] h-[132px] sm:w-[175px] sm:h-[175px] md:w-[250px] md:h-[250px] lg:w-[276px] lg:h-[276px] rounded-full p-1.5 md:p-2 bg-white/10 border border-white/20 shadow-[0_24px_50px_rgba(0,0,0,0.42)]">
                <img
                  key={slide.id}
                  src={slide.image}
                  alt={slide.eyebrow}
                  className="w-full h-full rounded-full object-cover transition duration-500"
                />

                {/* Floating top-left badge */}
                <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] text-[10px] md:text-[11px] font-extrabold shadow-lg absolute -left-2 md:-left-4 top-5">
                  <Sparkles className="w-3 h-3" />
                  {slide.badgeLeft}
                </span>

                {/* Floating bottom-left prep badge */}
                <span className="inline-flex items-center gap-1 px-2 md:px-2.5 py-1 rounded-full bg-white text-[var(--taj-pine)] text-[9.5px] md:text-[11px] font-extrabold shadow-lg absolute -left-1 md:-left-3 bottom-3 md:bottom-6">
                  <Clock className="w-3 h-3" />
                  {slide.badgeRight}
                </span>

                {/* Floating price tag */}
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[var(--taj-pine)] text-white border border-white/20 text-[10px] md:text-[12px] font-extrabold shadow-lg absolute -right-1 bottom-2 md:bottom-4 tabular-nums">
                  {slide.statPrice}
                </span>
              </div>
            </div>
          </div>

          {/* Slide indicator dots */}
          <div className="flex items-center justify-center gap-1.5 mt-4 md:mt-5 relative z-10">
            {HERO_SLIDES.map((s, idx) => {
              const active = idx === activeIndex;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-label={`Slide ${idx + 1}`}
                  onClick={() => setActiveIndex(idx)}
                  className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${
                    active ? 'w-5 bg-[var(--taj-coral)]' : 'w-1.5 bg-white/35 hover:bg-white/60'
                  }`}
                />
              );
            })}
          </div>

          {/* Image 2 Signature Organic Wavy Divider flowing into Cream/Surface */}
          <svg
            viewBox="0 0 1440 72"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="absolute bottom-0 left-0 w-full h-7 md:h-11 text-[var(--taj-surface)] pointer-events-none"
          >
            <path
              fill="currentColor"
              d="M0,40 C220,76 420,4 720,34 C1020,64 1230,10 1440,38 L1440,72 L0,72 Z"
            />
          </svg>
        </div>

        {/* Image 2 3-Metric Studio Bar + Coral Pill CTA right below wave */}
        <div className="bg-[var(--taj-surface)] px-4 md:px-8 py-3 md:py-3.5 flex items-center justify-between gap-3">
          <div className="grid grid-cols-3 gap-3 sm:gap-7 flex-1">
            {HERO_METRICS.map((m) => (
              <div key={m.label} className="min-w-0">
                <p className="text-[14px] md:text-[18px] font-extrabold text-[var(--taj-ink)] leading-tight tabular-nums">
                  {m.value}
                </p>
                <p className="text-[9.5px] md:text-[11px] font-semibold text-[var(--taj-ink-muted)] truncate">
                  {m.label}
                </p>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onOrderFeatured(slide.featuredItemId)}
            className="px-4 md:px-5 py-2 md:py-2.5 rounded-full bg-[var(--taj-coral)] hover:opacity-95 text-[var(--taj-plum-deep)] text-[11px] md:text-[12.5px] font-extrabold whitespace-nowrap shadow-sm transition active:scale-95 cursor-pointer shrink-0"
          >
            Order Dish
          </button>
        </div>
      </div>
    </section>
  );
}
