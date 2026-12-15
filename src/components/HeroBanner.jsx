import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ArrowRight, Sparkles, Clock, Sunrise, MoonStar, PauseCircle, Wrench } from 'lucide-react';
import { DishImage } from './DishImage';
import { getStoreClosedDisplayInfo } from '../services/dataService';

function splitHeadline(name) {
  const words = String(name || 'SMM Taj Imperia').trim().split(/\s+/);
  if (words.length <= 1) return { first: words[0], italic: 'Special', rest: '' };
  if (words.length === 2) return { first: words[0], italic: words[1], rest: '' };
  return {
    first: words[0],
    italic: words[1],
    rest: words.slice(2).join(' '),
  };
}

function renderClosedModeIcon(mode) {
  if (mode === 'maintenance') return <Wrench className="w-4 h-4" />;
  if (mode === 'closed_night') return <MoonStar className="w-4 h-4" />;
  if (mode === 'manual_paused') return <PauseCircle className="w-4 h-4" />;
  return <Sunrise className="w-4 h-4" />;
}

export function HeroBanner({
  items = [],
  loading = false,
  storeSettings = {},
  statusMode,
  rushRemainingSeconds,
  openTime,
  closeTime,
  closedInfo: closedInfoProp = null,
  onOrderFeatured,
  onExploreMenu,
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  const slides = useMemo(() => {
    const inStock = items.filter((d) => d && d.inStockNow !== false);
    const pool = inStock.length > 0 ? inStock : items;
    if (pool.length === 0) return [];

    const prioritized = [...pool].toSorted((a, b) => {
      const aScore = (a.isCombo ? 3 : 0) + (a.badge ? 2 : 0) + (Array.isArray(a.portions) && a.portions.length > 1 ? 1 : 0);
      const bScore = (b.isCombo ? 3 : 0) + (b.badge ? 2 : 0) + (Array.isArray(b.portions) && b.portions.length > 1 ? 1 : 0);
      return bScore - aScore;
    });

    return prioritized.slice(0, 3).map((dish) => {
      const parts = splitHeadline(dish.name);
      return {
        id: dish.id,
        eyebrow: dish.categoryName || 'SMM Taj Imperia Kitchen',
        line1: parts.first,
        italicWord: parts.italic,
        line2: parts.rest || (dish.categoryName || 'Multi-Cuisine Kitchen'),
        subtitle:
          dish.description ||
          dish.shortDesc ||
          `${dish.categoryName || 'Signature dish'} • Prepared fresh in ${dish.prepTime || '15–20 Min'}.`,
        featuredItemId: dish.id,
        image: dish.image,
        badgeLeft: dish.badge || dish.dietary || 'Freshly Prepared',
        badgeRight: dish.prepTime || '15–20 Min',
        statPrice: `₹${Math.round(Number(dish.price) || 0)}`,
        inStockNow: dish.inStockNow !== false,
      };
    });
  }, [items]);

  useEffect(() => {
    if (slides.length > 0 && activeIndex >= slides.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, slides.length]);

  useEffect(() => {
    if (paused || slides.length <= 1) return undefined;
    const id = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, 5600);
    return () => clearInterval(id);
  }, [paused, slides.length]);

  const metrics = useMemo(() => {
    const minP = Number(storeSettings?.kitchenPrepMinMins) || 15;
    const maxP = Number(storeSettings?.kitchenPrepMaxMins) || 20;
    const radius = Number(storeSettings?.deliveryRadiusKm) || 7;
    const inStockCount = items.filter((d) => d && d.inStockNow !== false).length;
    return [
      { value: `${minP}–${maxP} Min`, label: 'Kitchen Prep' },
      { value: 'Free ≤ 3 km', label: 'Local Delivery' },
      { value: inStockCount > 0 ? `${inStockCount} Live` : `${radius} km`, label: inStockCount > 0 ? 'Menu Dishes' : 'Delivery Zone' },
    ];
  }, [items, storeSettings]);

  const slide = slides[activeIndex] || null;
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;
  const isClosed = statusMode === 'closed';
  const isPaused = statusMode === 'rush';
  const closedInfo = useMemo(
    () => (isClosed ? (closedInfoProp || getStoreClosedDisplayInfo(storeSettings)) : null),
    [isClosed, closedInfoProp, storeSettings]
  );
  const isNightClosed = Boolean(isClosed && closedInfo?.closedMode === 'closed_night');
  const isMaintenanceClosed = Boolean(isClosed && closedInfo?.closedMode === 'maintenance');

  const statusTag =
    statusMode === 'open'
      ? {
          dot: 'bg-[#22C55E]',
          pillExtra: '',
          lead: '',
          text: `Open Now • ${openTime} – ${closeTime} • Delivery & Pickup`,
        }
      : isPaused
      ? {
          dot: 'bg-[#FBBF24] animate-pulse',
          pillExtra: 'border-amber-400/35 bg-black/35',
          lead: 'Kitchen Rush',
          text: `Orders resume in ${mins}m ${String(secs).padStart(2, '0')}s`,
        }
      : {
          dot: isNightClosed ? 'bg-[#C4B5FD]' : 'bg-[#F59E0B] animate-pulse',
          pillExtra: isNightClosed
            ? 'border-violet-300/35 bg-[#140F20]/80'
            : 'border-amber-400/35 bg-[#1C120B]/80',
          lead: closedInfo?.pillLead || 'Kitchen Closed',
          text: closedInfo?.pillCountdown || `Opens ${openTime}`,
        };

  return (
    <section
      id="hero-section"
      className={`hero-section max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-2 md:pt-4 pb-2 ${
        isClosed ? 'is-kitchen-closed' : ''
      } ${isNightClosed ? 'closed-mode-night' : ''} ${isMaintenanceClosed ? 'closed-mode-maintenance' : ''}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="rounded-[26px] md:rounded-[32px] overflow-hidden taj-surface select-none">
        <div
          className={`taj-hero-surface relative text-white px-4 pt-4 pb-10 md:px-10 md:pt-8 md:pb-14 ${
            isClosed ? 'is-kitchen-closed' : ''
          } ${isNightClosed ? 'closed-mode-night' : ''} ${isMaintenanceClosed ? 'closed-mode-maintenance' : ''}`}
        >
          {loading && !slide ? (
            <div className="grid grid-cols-12 gap-4 items-center py-6 relative z-10 animate-pulse">
              <div className="col-span-7 space-y-3">
                <div className="h-5 w-48 rounded-full bg-white/15" />
                <div className="h-10 w-64 rounded-2xl bg-white/20" />
                <div className="h-4 w-72 rounded-xl bg-white/15" />
                <div className="h-10 w-36 rounded-full bg-white/20" />
              </div>
              <div className="col-span-5 flex justify-center">
                <div className="w-[140px] h-[140px] md:w-[240px] md:h-[240px] rounded-full bg-white/15" />
              </div>
            </div>
          ) : slide ? (
            <>
              <div className="grid grid-cols-12 gap-3 md:gap-8 items-center relative z-10">
                {/* Left Copy */}
                <div className="col-span-7 md:col-span-7 space-y-2.5 md:space-y-4">
                  <div
                    id="restaurant-status-tag"
                    className={`restaurant-status-tag inline-flex flex-wrap items-center gap-1.5 px-2.5 md:px-3 py-1 rounded-full backdrop-blur-md border text-[10.5px] md:text-[11.5px] font-bold text-white/95 max-w-full whitespace-normal leading-snug ${
                      statusTag.pillExtra || 'bg-white/12 border-white/15'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${statusTag.dot} ${
                        statusMode === 'open' ? 'animate-pulse' : ''
                      }`}
                    />
                    {statusTag.lead ? (
                      <span className="inline-flex flex-wrap items-center gap-1">
                        <span className="font-extrabold text-white">{statusTag.lead}</span>
                        <span className="opacity-60" aria-hidden="true">·</span>
                        <span className="text-white/90 tabular-nums">{statusTag.text}</span>
                      </span>
                    ) : (
                      <span>{statusTag.text}</span>
                    )}
                  </div>

                  {isClosed && closedInfo ? (
                    <div className="hero-closed-showcase" id="hero-closed-showcase">
                      <h1
                        className="hero-closed-title text-[24px] sm:text-[31px] md:text-[44px] lg:text-[50px]"
                        id="hero-closed-title"
                      >
                        <span className="block" id="hero-closed-title-line1">
                          {closedInfo.heroTitleLine1}
                        </span>
                        <span className="block closed-title-accent" id="hero-closed-title-line2">
                          {closedInfo.heroTitleLine2}
                        </span>
                      </h1>

                      <div className="hero-closed-card" id="hero-closed-card">
                        <span className="hero-closed-icon-badge" id="hero-closed-icon-badge" aria-hidden="true">
                          {renderClosedModeIcon(closedInfo.closedMode)}
                        </span>
                        <div className="min-w-0">
                          <div className="text-[11.5px] md:text-[13px] font-extrabold text-[#FFFBF5] leading-snug" id="hero-closed-hours">
                            {closedInfo.heroHoursText}
                          </div>
                          <div className="text-[10px] md:text-[11.5px] font-medium text-white/75 leading-snug mt-0.5" id="hero-closed-hint">
                            {closedInfo.heroHintText}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <h1 className="text-[24px] sm:text-[31px] md:text-[44px] lg:text-[52px] leading-[1.04] tracking-[-0.02em] font-bold text-white">
                        <span className="font-editorial font-bold">{slide.line1} </span>
                        <span className="font-editorial italic font-semibold text-[var(--taj-coral)]">
                          {slide.italicWord}
                        </span>
                        {slide.line2 && <span className="block">{slide.line2}</span>}
                      </h1>

                      <p className="text-[11px] md:text-[14.5px] leading-relaxed text-white/80 max-w-[440px] line-clamp-2 md:line-clamp-none">
                        {slide.subtitle}
                      </p>
                    </>
                  )}

                  <div className="flex items-center gap-2.5 pt-0.5">
                    {!isClosed && !isPaused && (
                      <button
                        type="button"
                        onClick={() => onOrderFeatured(slide.featuredItemId)}
                        aria-label={`Order ${slide.line1} ${slide.italicWord}`}
                        className="w-10 h-10 md:w-12 md:h-12 rounded-full bg-[var(--taj-coral)] hover:opacity-95 text-[var(--taj-plum-deep)] flex items-center justify-center shadow-[0_8px_20px_rgba(232,140,126,0.38)] transition transform hover:scale-105 active:scale-95 cursor-pointer shrink-0"
                      >
                        <ArrowUpRight className="w-5 h-5 stroke-[2.4]" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={onExploreMenu}
                      className={`inline-flex items-center gap-1.5 px-4 md:px-5 py-2 md:py-2.5 rounded-full text-[11.5px] md:text-[13px] font-extrabold transition cursor-pointer ${
                        isClosed || isPaused
                          ? 'bg-[var(--taj-coral)] hover:opacity-95 text-[var(--taj-plum-deep)] shadow-[0_8px_20px_rgba(232,140,126,0.34)]'
                          : 'bg-white/12 hover:bg-white/20 border border-white/20 text-white'
                      }`}
                    >
                      <span>{isClosed || isPaused ? 'Browse Menu' : 'Explore Menu'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Right: Sculptural Studio Showcase */}
                <div className="col-span-5 md:col-span-5 flex flex-col items-center justify-center relative">
                  <div className="relative w-[132px] h-[132px] sm:w-[175px] sm:h-[175px] md:w-[250px] md:h-[250px] lg:w-[276px] lg:h-[276px] rounded-full p-1.5 md:p-2 bg-white/10 border border-white/20 shadow-[0_24px_50px_rgba(0,0,0,0.42)]">
                    <div className="w-full h-full rounded-full overflow-hidden bg-[#2B0E1A]">
                      {slide.image ? (
                        <DishImage
                          key={slide.id}
                          src={slide.image}
                          alt={slide.eyebrow}
                          tint="#2B0E1A"
                          className="w-full h-full rounded-full object-cover transition duration-500"
                        />
                      ) : (
                        <img
                          src="/images/taj-logo.png"
                          alt="SMM Taj Imperia"
                          className="w-full h-full rounded-full object-contain p-5 md:p-8"
                        />
                      )}
                    </div>

                    <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] text-[10px] md:text-[11px] font-extrabold shadow-lg absolute -left-2 md:-left-4 top-5 max-w-[165px] truncate">
                      <Sparkles className="w-3 h-3 shrink-0" />
                      <span className="truncate">{slide.badgeLeft}</span>
                    </span>

                    <span className="inline-flex items-center gap-1 px-2 md:px-2.5 py-1 rounded-full bg-white text-[var(--taj-pine)] text-[9.5px] md:text-[11px] font-extrabold shadow-lg absolute -left-1 md:-left-3 bottom-3 md:bottom-6">
                      <Clock className="w-3 h-3" />
                      {slide.badgeRight}
                    </span>

                    <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[var(--taj-pine)] text-white border border-white/20 text-[10px] md:text-[12px] font-extrabold shadow-lg absolute -right-1 bottom-2 md:bottom-4 tabular-nums">
                      {slide.statPrice}
                    </span>
                  </div>
                </div>
              </div>

              {slides.length > 1 && (
                <div className="flex items-center justify-center gap-1.5 mt-4 md:mt-5 relative z-10">
                  {slides.map((s, idx) => {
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
              )}
            </>
          ) : (
            <div className="py-8 space-y-3 relative z-10">
              <div
                id="restaurant-status-tag"
                className={`restaurant-status-tag inline-flex flex-wrap items-center gap-1.5 px-2.5 md:px-3 py-1 rounded-full border text-[11px] font-bold text-white/95 max-w-full whitespace-normal leading-snug ${
                  statusTag.pillExtra || 'bg-white/12 border-white/15'
                }`}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${statusTag.dot}`} />
                {statusTag.lead ? (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    <span className="font-extrabold text-white">{statusTag.lead}</span>
                    <span className="opacity-60" aria-hidden="true">·</span>
                    <span className="text-white/90 tabular-nums">{statusTag.text}</span>
                  </span>
                ) : (
                  <span>{statusTag.text}</span>
                )}
              </div>
              {isClosed && closedInfo ? (
                <div className="hero-closed-showcase" id="hero-closed-showcase">
                  <h1 className="hero-closed-title text-[28px] md:text-[42px]" id="hero-closed-title">
                    <span className="block" id="hero-closed-title-line1">{closedInfo.heroTitleLine1}</span>
                    <span className="block closed-title-accent" id="hero-closed-title-line2">{closedInfo.heroTitleLine2}</span>
                  </h1>
                  <div className="hero-closed-card" id="hero-closed-card">
                    <span className="hero-closed-icon-badge" id="hero-closed-icon-badge" aria-hidden="true">
                      {renderClosedModeIcon(closedInfo.closedMode)}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12px] md:text-[13px] font-extrabold text-[#FFFBF5]" id="hero-closed-hours">
                        {closedInfo.heroHoursText}
                      </div>
                      <div className="text-[10.5px] md:text-[11.5px] font-medium text-white/75 mt-0.5" id="hero-closed-hint">
                        {closedInfo.heroHintText}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <h1 className="text-[28px] md:text-[42px] font-bold text-white">
                  <span className="font-editorial">SMM </span>
                  <span className="font-editorial italic text-[var(--taj-coral)]">Taj Imperia</span>
                </h1>
              )}
              <button
                type="button"
                onClick={onExploreMenu}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] text-[13px] font-extrabold cursor-pointer"
              >
                <span>{isClosed || isPaused ? 'Browse Menu' : 'Explore Live Kitchen'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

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

        <div className="bg-[var(--taj-surface)] px-4 md:px-8 py-3 md:py-3.5 flex items-center justify-between gap-3">
          <div className="grid grid-cols-3 gap-3 sm:gap-7 flex-1">
            {metrics.map((m) => (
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
            onClick={() => (!isClosed && !isPaused && slide ? onOrderFeatured(slide.featuredItemId) : onExploreMenu())}
            className="px-4 md:px-5 py-2 md:py-2.5 rounded-full bg-[var(--taj-coral)] hover:opacity-95 text-[var(--taj-plum-deep)] text-[11px] md:text-[12.5px] font-extrabold whitespace-nowrap shadow-sm transition active:scale-95 cursor-pointer shrink-0"
          >
            {isClosed || isPaused ? 'Browse Menu' : (slide ? 'Order Dish' : 'Explore Menu')}
          </button>
        </div>
      </div>
    </section>
  );
}
