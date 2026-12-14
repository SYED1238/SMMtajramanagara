import React from 'react';
import { X, Utensils, Check, ChevronRight } from 'lucide-react';
import { DishImage } from './DishImage';
import { isTransparentCategoryCutoutUrl } from '../services/dataService';
import { useModalScrollLock } from '../utils/scrollLock';

export function CategoryExplorerModal({
  open,
  categories = [],
  items = [],
  activeCategory,
  mainCornerImage = '/images/taj-logo.png',
  outletLabel = 'SMM Taj Imperia',
  onSelectCategory,
  onClose,
}) {
  useModalScrollLock(open);
  if (!open) return null;

  const allEntries = [
    {
      id: null,
      label: 'All Dishes',
      subtitle: `Complete live ${outletLabel} menu`,
      image: mainCornerImage || '/images/taj-logo.png',
      emoji: '🍽️',
      tint: '#2B0E1A',
      count: items.length,
    },
    ...categories.map((cat) => ({
      ...cat,
      count: items.filter((i) => i.category === cat.id).length,
    })),
  ];

  return (
    <div
      data-scroll-lock-overlay="open"
      role="dialog"
      aria-modal="true"
      className="taj-modal-backdrop fixed inset-0 z-50 bg-[#180B10]/55 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-[500px] max-h-[82dvh] bg-[var(--taj-bg)] rounded-t-[28px] md:rounded-[28px] overflow-hidden flex flex-col shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="md:hidden pt-2.5 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-[var(--taj-border)]" />
        </div>

        <div className="px-5 py-3.5 border-b border-[var(--taj-border)] flex items-center justify-between bg-[var(--taj-surface)]">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-pine)] bg-[var(--taj-coral-soft)] px-2.5 py-0.5 rounded-full">
              <Utensils className="w-3 h-3" /> Kitchen Explorer
            </span>
            <h3 className="text-[19px] font-extrabold text-[var(--taj-ink)] mt-1">
              All Categories ({categories.length})
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close categories"
            className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar p-4 space-y-2">
          {allEntries.map((entry) => {
            const isSelected = activeCategory === entry.id;
            return (
              <button
                key={entry.id ?? 'all'}
                type="button"
                onClick={() => {
                  onSelectCategory(entry.id);
                  onClose();
                }}
                className={`w-full p-2.5 rounded-[18px] flex items-center gap-3 text-left transition cursor-pointer border ${
                  isSelected
                    ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-sm'
                    : 'bg-[var(--taj-surface)] border-[var(--taj-border)] hover:border-[var(--taj-coral)]'
                }`}
              >
                <div className="w-14 h-14 rounded-[14px] overflow-hidden shrink-0 relative border border-[var(--taj-border)]/70">
                  <DishImage
                    src={entry.image}
                    alt={entry.label}
                    tint={entry.tint}
                    emoji={entry.emoji || '🍽️'}
                    className={`w-full h-full ${
                      entry.id === null
                        ? 'object-contain bg-[#2B0E1A] p-1'
                        : isTransparentCategoryCutoutUrl(entry.image)
                        ? 'object-contain bg-transparent'
                        : 'object-cover'
                    }`}
                  />
                  {isSelected && (
                    <span className="absolute top-1 right-1 w-5 h-5 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center border border-white">
                      <Check className="w-3 h-3 stroke-[3]" />
                    </span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="text-[13.5px] font-extrabold text-[var(--taj-ink)] truncate">
                      {entry.label}
                    </h4>
                    <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-[var(--taj-surface-soft)] text-[var(--taj-ink-muted)] shrink-0">
                      {entry.count}
                    </span>
                  </div>
                  {entry.subtitle && (
                    <p className="text-[11px] text-[var(--taj-ink-muted)] truncate mt-0.5">
                      {entry.subtitle}
                    </p>
                  )}
                </div>
                <ChevronRight className="w-4 h-4 text-[var(--taj-ink-muted)] shrink-0" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
