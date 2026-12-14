import React, { useState } from 'react';
import { ChevronRight, ChevronDown, ChevronUp, Check } from 'lucide-react';
import { DishImage } from './DishImage';
import { isTransparentCategoryCutoutUrl } from '../services/dataService';

export function CategoryStrip({
  categories = [],
  activeCategory,
  onSelectCategory,
  onOpenAllCategories,
}) {
  const [expanded, setExpanded] = useState(false);

  const entries = [
    { id: null, label: 'All', image: '/images/taj-logo.png', emoji: '🍽️', tint: '#F4EAE6' },
    ...categories,
  ];

  return (
    <section className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-2">
      <div className="flex items-center justify-between mb-1.5">
        <h2 className="text-[14px] md:text-[16px] font-extrabold text-[var(--taj-ink)]">
          Categories ({categories.length})
        </h2>
        <button
          type="button"
          onClick={onOpenAllCategories}
          className="inline-flex items-center gap-0.5 text-[11.5px] md:text-[12.5px] font-bold text-[var(--taj-coral)] hover:opacity-80 cursor-pointer"
        >
          <span>View All</span>
          <ChevronRight className="w-3.5 h-3.5 stroke-[2.5]" />
        </button>
      </div>

      <div className="flex items-start gap-2">
        <div
          className={`flex-1 pt-2 pb-1 px-0.5 ${
            expanded
              ? 'grid grid-cols-4 gap-x-2 gap-y-3 md:grid-cols-8 md:gap-3'
              : 'flex items-start gap-2.5 overflow-x-auto no-scrollbar md:grid md:grid-cols-8 md:gap-3 md:overflow-visible'
          }`}
        >
          {entries.map((cat) => {
            const isActive = activeCategory === cat.id;
            return (
              <button
                key={cat.id ?? 'all'}
                type="button"
                onClick={() => onSelectCategory(cat.id)}
                className={`${
                  expanded ? 'w-full' : 'w-[64px] md:w-full'
                } shrink-0 flex flex-col items-center group cursor-pointer focus:outline-none`}
              >
                <div
                  className={`relative w-[60px] h-[60px] md:w-[68px] md:h-[68px] rounded-[18px] p-1 transition-all ${
                    isActive
                      ? 'bg-[var(--taj-surface)] ring-2 ring-[var(--taj-pine)] shadow-md -translate-y-0.5'
                      : 'bg-[var(--taj-surface)] border border-[var(--taj-border)] shadow-xs group-hover:-translate-y-0.5'
                  }`}
                >
                  <div className="w-full h-full rounded-[13px] overflow-hidden">
                    <DishImage
                      src={cat.image}
                      alt={cat.label}
                      tint={cat.tint}
                      emoji={cat.emoji || '🍽️'}
                      className={`w-full h-full ${
                        cat.id === null
                          ? 'object-contain bg-[#2B0E1A] p-1'
                          : isTransparentCategoryCutoutUrl(cat.image)
                          ? 'object-contain bg-transparent'
                          : 'object-cover'
                      }`}
                    />
                  </div>
                  {isActive && (
                    <span className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[var(--taj-pine)] text-white border-2 border-[var(--taj-surface)] flex items-center justify-center shadow">
                      <Check className="w-2.5 h-2.5 stroke-[3.2]" />
                    </span>
                  )}
                </div>
                <span
                  className={`mt-1.5 text-[10.5px] md:text-[11.5px] leading-tight text-center line-clamp-2 transition-colors ${
                    isActive
                      ? 'font-extrabold text-[var(--taj-ink)]'
                      : 'font-semibold text-[var(--taj-ink-muted)] group-hover:text-[var(--taj-ink)]'
                  }`}
                >
                  {cat.label}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-label="Toggle all categories"
          className="md:hidden mt-5 w-8 h-8 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] shrink-0 cursor-pointer"
        >
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>
    </section>
  );
}
