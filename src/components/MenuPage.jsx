import React, { useState } from 'react';
import { Search, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { CategoryStrip } from './CategoryStrip';
import { DishCard } from './DishCard';

export function MenuPage({
  items,
  categories,
  cart,
  activeCategory,
  onSelectCategory,
  onOpenCategoriesModal,
  searchQuery,
  onSearchChange,
  onSelectDish,
  onQuickAdd,
  onIncrementDish,
  onDecrementDish,
  favorites,
  onToggleFavorite,
  userName,
  isLoggedIn,
  activeAvatar,
  isEmbedded = false,
}) {
  const [dietFilter, setDietFilter] = useState('All'); // 'All' | 'Veg' | 'Non-Veg'

  const filteredItems = items.filter((item) => {
    const matchesCat = !activeCategory || item.category === activeCategory;
    const matchesDiet = dietFilter === 'All' || item.dietary === dietFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.shortDesc.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q);
    return matchesCat && matchesDiet && matchesSearch;
  });

  const getCartQtyForDish = (dishId) =>
    cart
      .filter((entry) => entry.dish.id === dishId)
      .reduce((sum, entry) => sum + entry.quantity, 0);

  const recentlyOrdered = items.filter((i) =>
    [
      'taj-royal-shahi-bowl',
      'harvest-herb-paneer-bowl',
      'nizami-lamb-dum-biryani',
      'saffron-pistachio-tres-leches',
    ].includes(i.id)
  );

  const firstName = isLoggedIn ? userName.split(' ')[0] : 'Guest';

  return (
    <div
      className={`max-w-[1260px] mx-auto w-full px-3.5 md:px-6 space-y-4 animate-pop-in ${
        isEmbedded ? 'pt-1 pb-4 md:pt-2 md:pb-5' : 'pb-6 md:py-5'
      }`}
    >
      {/* 1. SMM Taj Imperia Greeting Header + Kitchen Capsule */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <div>
          <h2 className="text-[20px] md:text-[26px] font-extrabold text-[var(--taj-ink)] leading-tight">
            Hi {firstName} 👋
          </h2>
          <p className="text-[12px] md:text-[13.5px] text-[var(--taj-ink-muted)] mt-0.5 font-medium">
            Freshly plated bowls, grills &amp; biryani crafted for you.
          </p>
        </div>

        <div className="taj-pill rounded-full px-2.5 py-1.5 flex items-center gap-2 shrink-0">
          <div className="flex -space-x-2">
            <span className="w-7 h-7 rounded-full bg-[var(--taj-coral-soft)] border-2 border-[var(--taj-surface)] flex items-center justify-center text-[13px]">
              🍲
            </span>
            <span
              className="w-7 h-7 rounded-full border-2 border-[var(--taj-surface)] flex items-center justify-center text-[13px]"
              style={{ backgroundColor: activeAvatar?.bg || 'var(--taj-surface-soft)' }}
            >
              {isLoggedIn && activeAvatar ? activeAvatar.emoji : '👤'}
            </span>
          </div>
          <span className="text-[10.5px] md:text-[11px] font-extrabold text-[var(--taj-ink)] leading-[1.1] pr-1">
            SMM Taj Imperia
            <br />
            Kitchen
          </span>
        </div>
      </div>

      {/* 2. Pill Search Bar + Dietary Chips */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
        <div className="flex-1 taj-pill rounded-full px-4 py-2.5 flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--taj-coral)] shrink-0 stroke-[2.2]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search Shahi Bowl, Paneer Quinoa, Biryani, Tres Leches..."
            className="w-full bg-transparent text-[12.5px] md:text-[13.5px] text-[var(--taj-ink)] placeholder:text-[var(--taj-ink-muted)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="text-[11px] font-extrabold text-[var(--taj-pine)] px-2.5 py-0.5 rounded-full bg-[var(--taj-surface-soft)] cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {['All', 'Veg', 'Non-Veg'].map((tag) => {
            const active = dietFilter === tag;
            return (
              <button
                key={tag}
                type="button"
                onClick={() => setDietFilter(tag)}
                className={`px-3.5 py-2 rounded-full text-[11.5px] font-extrabold transition cursor-pointer border ${
                  active
                    ? 'bg-[var(--taj-pine)] text-white border-[var(--taj-pine)]'
                    : 'bg-[var(--taj-surface)] text-[var(--taj-ink-muted)] border-[var(--taj-border)] hover:text-[var(--taj-ink)]'
                }`}
              >
                {tag}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Categories Strip (reusing unified component without padding duplication) */}
      <div className="-mx-3.5 md:-mx-6">
        <CategoryStrip
          categories={categories}
          activeCategory={activeCategory}
          onSelectCategory={onSelectCategory}
          onOpenAllCategories={onOpenCategoriesModal}
        />
      </div>

      {/* 4. Quick Reorder Strip */}
      {!activeCategory && !searchQuery.trim() && dietFilter === 'All' && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)] inline-flex items-center gap-1">
                <Sparkles className="w-3 h-3" /> Quick Reorder
              </span>
              <h3 className="text-[14px] md:text-[16px] font-extrabold text-[var(--taj-ink)] flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                <span>Your Recently Ordered</span>
              </h3>
            </div>
            <span className="text-[11px] font-bold text-[var(--taj-ink-muted)]">
              {recentlyOrdered.length} favorites
            </span>
          </div>

          <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {recentlyOrdered.map((dish) => {
              const qty = getCartQtyForDish(dish.id);
              return (
                <div
                  key={dish.id}
                  onClick={() => onSelectDish(dish)}
                  className="w-[196px] md:w-[228px] shrink-0 taj-surface rounded-2xl p-2 flex items-center gap-2.5 cursor-pointer hover:opacity-95 transition"
                >
                  <img
                    src={dish.image}
                    alt={dish.name}
                    className="w-12 h-12 rounded-xl object-cover shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] font-bold text-[var(--taj-ink)] truncate">
                      {dish.name}
                    </p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-[11.5px] font-extrabold text-[var(--taj-ink)] tabular-nums">
                        ₹{dish.price.toFixed(0)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuickAdd(dish);
                        }}
                        className="w-6 h-6 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center cursor-pointer"
                      >
                        {qty > 0 ? (
                          <span className="text-[10px] font-extrabold tabular-nums">{qty}</span>
                        ) : (
                          <Plus className="w-3.5 h-3.5 stroke-[2.6]" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. Results meta */}
      <div className="flex items-center justify-between text-[11.5px] font-bold text-[var(--taj-ink-muted)]">
        <span>
          Showing {filteredItems.length} {filteredItems.length === 1 ? 'dish' : 'dishes'}
        </span>
        <span className="text-[var(--taj-coral)]">Tap card for macros &amp; customization</span>
      </div>

      {/* 6. 2-Column Mobile / 4-Column Desktop Studio Cards */}
      {filteredItems.length === 0 ? (
        <div className="taj-surface rounded-[24px] p-8 text-center">
          <p className="text-[14px] font-extrabold text-[var(--taj-ink)]">
            No dishes matched your filter
          </p>
          <button
            type="button"
            onClick={() => {
              onSearchChange('');
              onSelectCategory(null);
              setDietFilter('All');
            }}
            className="mt-3 px-5 py-2 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
          >
            Show Full Menu ({items.length})
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
          {filteredItems.map((dish) => (
            <DishCard
              key={dish.id}
              dish={dish}
              cartQty={getCartQtyForDish(dish.id)}
              isFavorite={favorites.includes(dish.id)}
              onSelectDish={onSelectDish}
              onQuickAdd={onQuickAdd}
              onIncrement={onIncrementDish}
              onDecrement={onDecrementDish}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </div>
      )}
    </div>
  );
}
