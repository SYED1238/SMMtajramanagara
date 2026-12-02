import React from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { DishCard } from './DishCard';

export function PopularPicks({
  items,
  cart,
  favorites,
  activeCategory,
  onSelectDish,
  onQuickAdd,
  onIncrementDish,
  onDecrementDish,
  onToggleFavorite,
  onExploreMenu,
  onResetFilter,
}) {
  const getQty = (dishId) =>
    cart
      .filter((entry) => entry.dish.id === dishId)
      .reduce((sum, entry) => sum + entry.quantity, 0);

  const displayed = activeCategory
    ? items.filter((item) => item.category === activeCategory)
    : items.slice(0, 8);

  return (
    <section className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-3 pb-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
            <Sparkles className="w-3 h-3" /> Curated Chef Selection
          </span>
          <h2 className="text-[16px] md:text-[20px] font-extrabold text-[var(--taj-ink)] leading-tight">
            {activeCategory ? 'Filtered Dishes' : 'Signature Bowls & Grills'}
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {activeCategory && (
            <button
              type="button"
              onClick={onResetFilter}
              className="px-3 py-1 rounded-full taj-pill text-[11px] font-bold text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)] cursor-pointer"
            >
              Show All
            </button>
          )}
          <button
            type="button"
            onClick={onExploreMenu}
            className="inline-flex items-center gap-1 text-[11.5px] md:text-[12.5px] font-bold text-[var(--taj-pine)] hover:opacity-80 cursor-pointer"
          >
            <span>Full Menu</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
        {displayed.map((dish) => (
          <DishCard
            key={dish.id}
            dish={dish}
            cartQty={getQty(dish.id)}
            isFavorite={favorites.includes(dish.id)}
            onSelectDish={onSelectDish}
            onQuickAdd={onQuickAdd}
            onIncrement={onIncrementDish}
            onDecrement={onDecrementDish}
            onToggleFavorite={onToggleFavorite}
          />
        ))}
      </div>
    </section>
  );
}
