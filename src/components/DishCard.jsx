import React from 'react';
import { Heart, Plus, Minus, Clock } from 'lucide-react';

/**
 * Shared Reference Image 2 vertical studio food card:
 * Soft studio-tinted photo frame on top, crisp metadata & price + qty stepper below.
 */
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
  return (
    <article
      onClick={() => onSelectDish(dish)}
      className="taj-surface rounded-[22px] p-2.5 flex flex-col justify-between group cursor-pointer hover:-translate-y-0.5 transition duration-200"
    >
      <div>
        {/* Upper Studio Image Container (Reference Image 2 Card Proportions) */}
        <div
          className="relative rounded-[16px] overflow-hidden aspect-[4/3.6] mb-2.5"
          style={{ backgroundColor: dish.tint || 'var(--taj-surface-soft)' }}
        >
          <img
            src={dish.image}
            alt={dish.name}
            className="w-full h-full object-cover group-hover:scale-105 transition duration-500"
            loading="lazy"
          />

          {/* Top-left Prep Pill */}
          <span className="absolute top-2 left-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/90 backdrop-blur-xs text-[#112A25] text-[9.5px] font-extrabold shadow-xs">
            <Clock className="w-2.5 h-2.5" />
            {dish.prepTime}
          </span>

          {/* Top-right Favorite Heart */}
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

          {/* Bottom-left dietary dot */}
          <span
            title={dish.dietary}
            className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-xs text-white text-[9px] font-bold flex items-center gap-1"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                dish.dietary === 'Veg' ? 'bg-[#4ADE80]' : 'bg-[#F87171]'
              }`}
            />
            {dish.dietary}
          </span>
        </div>

        {/* Dish Title + Short Subtitle */}
        <div className="px-0.5">
          <h3 className="text-[13px] md:text-[14px] font-extrabold text-[var(--taj-ink)] leading-snug line-clamp-1">
            {dish.name}
          </h3>
          <p className="text-[10.5px] md:text-[11px] text-[var(--taj-ink-muted)] mt-0.5 line-clamp-1">
            {dish.shortDesc}
          </p>
        </div>
      </div>

      {/* Bottom Price & Add / Stepper Row */}
      <div className="mt-2.5 pt-2 border-t border-[var(--taj-border)] px-0.5 flex items-center justify-between gap-2">
        <div>
          <span className="text-[14px] md:text-[15px] font-black text-[var(--taj-ink)] tabular-nums">
            ₹{dish.price.toFixed(0)}
          </span>
          <span className="block text-[9.5px] font-semibold text-[var(--taj-ink-muted)]">
            {dish.rating} ★ • {dish.calories}
          </span>
        </div>

        {cartQty > 0 ? (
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
              onQuickAdd(dish);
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
