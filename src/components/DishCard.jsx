import React from 'react';
import { Heart, Plus, Minus, Clock } from 'lucide-react';
import { DishImage } from './DishImage';
import {
  normalizePortionVariants,
  resolveDishPortion,
  resolveDishDefaultPrice,
} from '../services/dataService';

export function DishCard({
  dish,
  cartQty = 0,
  isFavorite = false,
  onSelectDish,
  onQuickAdd,
  onIncrement,
  onDecrement,
  onToggleFavorite,
}) {
  const unavailable = dish.inStockNow === false;
  const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
  const hasHalfFull = Boolean(pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length === 2);
  const legacyPortionsList = Array.isArray(dish.portions) ? dish.portions : [];
  const portionsList = hasHalfFull
    ? pv.portions.map((p) => ({
        ...p,
        id: p.key,
        isUnifiedPortion: true,
      }))
    : legacyPortionsList;
  const hasVariants = hasHalfFull || portionsList.length > 1;
  const variantPrices = hasHalfFull
    ? portionsList.map((p) => Number(p.price) || dish.price)
    : portionsList.map((p) => dish.price + (Number(p?.delta) || 0));
  const minVariantPrice = hasVariants ? Math.min(...variantPrices) : dish.price;
  const maxVariantPrice = hasVariants ? Math.max(...variantPrices) : dish.price;
  const preferredHalfFull = hasHalfFull
    ? resolveDishPortion(dish, '', '', { preferInStock: true })?.portion || pv.portions[1]
    : null;
  const displayStrikePrice = hasHalfFull
    ? (preferredHalfFull?.originalPrice && preferredHalfFull.originalPrice > (preferredHalfFull?.price || 0)
        ? preferredHalfFull.originalPrice
        : null)
    : (dish.originalPrice > dish.price ? dish.originalPrice : null);

  return (
    <article
      onClick={() => onSelectDish(dish)}
      className="taj-dish-card taj-surface rounded-[22px] p-2.5 flex flex-col justify-between group cursor-pointer hover:-translate-y-0.5 transition duration-200"
    >
      <div>
        <div
          className="relative rounded-[16px] overflow-hidden aspect-[4/3.6] mb-2.5 border border-[var(--taj-border)]/70"
          style={{ backgroundColor: dish.tint || 'var(--taj-surface-soft)' }}
        >
          <DishImage
            src={dish.image}
            alt={dish.name}
            tint={dish.tint}
            showLabel
            className={`w-full h-full object-cover transition duration-500 ${
              unavailable ? 'opacity-55 grayscale-[40%]' : 'group-hover:scale-105'
            }`}
            placeholderClassName={unavailable ? 'opacity-65' : ''}
          />

          <span className="taj-card-pill-blur taj-card-pill-prep absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/90 backdrop-blur-xs text-[#112A25] text-[9.5px] font-extrabold shadow-xs">
            <Clock className="w-2.5 h-2.5" />
            {dish.prepTime}
          </span>

          <button
            type="button"
            aria-label={isFavorite ? `Remove ${dish.name} from saved` : `Save ${dish.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(dish.id);
            }}
            className={`absolute top-2 right-2 w-7 h-7 rounded-full flex items-center justify-center shadow-xs transition cursor-pointer ${
              isFavorite
                ? 'bg-[var(--taj-coral)] text-[var(--taj-plum-deep)]'
                : 'bg-white/90 text-[#112A25] hover:bg-white'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
          </button>

          <span
            title={dish.dietary}
            className="taj-card-pill-blur taj-card-pill-diet absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-xs text-white text-[9px] font-bold flex items-center gap-1"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                dish.dietary === 'Veg' ? 'bg-[#4ADE80]' : 'bg-[#F87171]'
              }`}
            />
            {dish.dietary}
          </span>

          {unavailable && (
            <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-full bg-[#1E293B]/90 text-white text-[9px] font-extrabold">
              {dish.stockReason || 'Sold Out'}
            </span>
          )}
        </div>

        <div className="px-0.5">
          <div className="flex items-start justify-between gap-1">
            <h3 className="text-[13px] md:text-[14px] font-extrabold text-[var(--taj-ink)] leading-snug line-clamp-2">
              {dish.name}
            </h3>
          </div>

          {dish.badge && (
            <span className="inline-block mt-1 px-2 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-plum)] text-[9.5px] font-extrabold leading-tight">
              {dish.badge}
            </span>
          )}

          {(dish.shortDesc || dish.cornerName) && !dish.badge && (
            <p className="text-[10.5px] md:text-[11px] text-[var(--taj-ink-muted)] mt-0.5 line-clamp-2">
              {dish.cornerName ? `${dish.cornerName}${dish.shortDesc ? ` • ${dish.shortDesc}` : ''}` : dish.shortDesc}
            </p>
          )}

          {dish.isCombo && Array.isArray(dish.comboItems) && dish.comboItems.length > 0 && (
            <p className="text-[10px] font-semibold text-[var(--taj-ink-muted)] mt-1 line-clamp-2">
              {dish.comboItems.join(' • ')}
            </p>
          )}

          {hasVariants && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {portionsList.map((p) => {
                const vPrice = hasHalfFull ? Number(p.price) : dish.price + (Number(p?.delta) || 0);
                const portionOut = hasHalfFull && p.inStock === false;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectDish(dish, p);
                    }}
                    className={`px-2 py-0.5 rounded-full border text-[9.5px] font-bold tabular-nums cursor-pointer transition ${
                      portionOut
                        ? 'bg-[var(--taj-surface-soft)] border-[var(--taj-border)] text-[var(--taj-ink-muted)] line-through opacity-75'
                        : 'bg-[var(--taj-bg)] border-[var(--taj-border)] hover:border-[var(--taj-pine)] text-[var(--taj-ink)]'
                    }`}
                  >
                    {p.label} ₹{vPrice.toFixed(0)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="mt-2.5 pt-2 border-t border-[var(--taj-border)] px-0.5 flex items-center justify-between gap-2">
        <div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[14px] md:text-[15px] font-black text-[var(--taj-ink)] tabular-nums">
              {hasVariants && maxVariantPrice > minVariantPrice
                ? `₹${minVariantPrice.toFixed(0)}–₹${maxVariantPrice.toFixed(0)}`
                : `₹${(hasHalfFull ? resolveDishDefaultPrice(dish) : dish.price).toFixed(0)}`}
            </span>
            {displayStrikePrice && (
              <span className="text-[10.5px] text-[var(--taj-ink-muted)] line-through tabular-nums">
                ₹{Number(displayStrikePrice).toFixed(0)}
              </span>
            )}
          </div>
          <span className="block text-[9.5px] font-semibold text-[var(--taj-ink-muted)]">
            {dish.categoryName || 'SMM Taj Imperia'}
          </span>
        </div>

        {unavailable ? (
          <span className="px-2.5 py-1 rounded-full bg-[var(--taj-surface-soft)] text-[var(--taj-ink-muted)] text-[10px] font-extrabold shrink-0">
            Unavailable
          </span>
        ) : cartQty > 0 ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--taj-pine)] text-white px-1.5 py-1 shadow-xs"
          >
            <button
              type="button"
              aria-label={`Decrease ${dish.name}`}
              onClick={() => onDecrement(dish.id)}
              className="w-5 h-5 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="w-4 text-center text-[11px] font-extrabold tabular-nums">
              {cartQty}
            </span>
            <button
              type="button"
              aria-label={`Increase ${dish.name}`}
              onClick={() => onIncrement(dish)}
              className="w-5 h-5 rounded-full bg-white text-[var(--taj-pine)] flex items-center justify-center cursor-pointer"
            >
              <Plus className="w-3 h-3 stroke-[2.8]" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-label={`Add ${dish.name} to cart`}
            onClick={(e) => {
              e.stopPropagation();
              if (hasVariants) {
                const defaultTarget = hasHalfFull
                  ? (portionsList.find((p) => p.key === preferredHalfFull?.key && p.inStock !== false) || portionsList.find((p) => p.inStock !== false) || portionsList[0])
                  : portionsList[0];
                onSelectDish(dish, defaultTarget);
              } else {
                onQuickAdd(dish);
              }
            }}
            className="w-8 h-8 rounded-full bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white flex items-center justify-center shadow-sm transition active:scale-90 cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4 stroke-[2.6]" />
          </button>
        )}
      </div>
    </article>
  );
}
