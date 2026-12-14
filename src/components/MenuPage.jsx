import React, { useMemo, useState } from 'react';
import { Search, Store, Plus, RotateCcw, Sparkles, RefreshCw, AlertCircle, Sunrise, MoonStar, PauseCircle, Zap } from 'lucide-react';
import { CategoryStrip } from './CategoryStrip';
import { DishCard } from './DishCard';
import { DishImage } from './DishImage';
import {
  normalizePortionVariants,
  resolveDishPortion,
  resolveDishDefaultPrice,
  stripHalfFullFromDishName,
  getStoreClosedDisplayInfo,
} from '../services/dataService';

function renderStripIcon(mode) {
  if (mode === 'rush_paused') return <Zap className="w-4 h-4" />;
  if (mode === 'closed_night') return <MoonStar className="w-4 h-4" />;
  if (mode === 'manual_paused') return <PauseCircle className="w-4 h-4" />;
  return <Sunrise className="w-4 h-4" />;
}

export function MenuPage({
  items = [],
  categories = [],
  outletCorners = [],
  activeOutlet = 'main',
  onSelectOutlet,
  onOpenCornersExplorer,
  orders = [],
  loading = false,
  error = '',
  onRetryMenu,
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
  statusMode = 'open',
  rushRemainingSeconds = 0,
  storeSettings = {},
  closedInfo: closedInfoProp = null,
  isEmbedded = false,
}) {
  const [dietFilter, setDietFilter] = useState('All'); // 'All' | 'Veg' | 'Non-Veg'

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const matchesCat = !activeCategory || item.category === activeCategory;
      const matchesDiet = dietFilter === 'All' || item.dietary === dietFilter;
      const comboText = Array.isArray(item.comboItems) ? item.comboItems.join(' ').toLowerCase() : '';
      const matchesSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        (item.shortDesc || '').toLowerCase().includes(q) ||
        (item.description || '').toLowerCase().includes(q) ||
        comboText.includes(q) ||
        (item.categoryName || '').toLowerCase().includes(q) ||
        (item.category || '').toLowerCase().includes(q) ||
        (item.badge || '').toLowerCase().includes(q) ||
        (item.cornerName || '').toLowerCase().includes(q);
      return matchesCat && matchesDiet && matchesSearch;
    });
  }, [items, activeCategory, dietFilter, searchQuery]);

  const groupedSections = useMemo(() => {
    const byCat = new Map();
    for (const item of filteredItems) {
      const key = item.category || 'uncategorized';
      if (!byCat.has(key)) byCat.set(key, []);
      byCat.get(key).push(item);
    }

    const sections = [];
    const seenCats = new Set();
    for (const cat of categories) {
      const catItems = byCat.get(cat.id) || [];
      seenCats.add(cat.id);
      if (catItems.length > 0) {
        sections.push({
          id: cat.id,
          name: cat.name,
          emoji: cat.emoji || '🍽️',
          subtitle: cat.subtitle || '',
          items: catItems,
        });
      }
    }
    for (const [catId, catItems] of byCat.entries()) {
      if (!seenCats.has(catId) && catItems.length > 0) {
        sections.push({
          id: catId,
          name: catItems[0]?.categoryName || catId,
          emoji: '🍽️',
          subtitle: '',
          items: catItems,
        });
      }
    }
    return sections;
  }, [categories, filteredItems]);

  const getCartQtyForDish = (dishId) =>
    cart
      .filter((entry) => entry.dish.id === dishId)
      .reduce((sum, entry) => sum + entry.quantity, 0);

  // Real order-based Quick Reorder when customer has past orders
  const highlightItems = useMemo(() => {
    const byId = new Map(items.map((d) => [d.id, d]));
    const byName = new Map(items.map((d) => [String(d.name || '').toLowerCase(), d]));
    const byStripped = new Map();
    const legacyHalfMap = new Map();
    for (const d of items) {
      if (!d) continue;
      if (d.name) {
        const st = stripHalfFullFromDishName(d.name);
        if (st.normalizedKey) byStripped.set(st.normalizedKey, d);
      }
      const backupHalfId = d.portionVariants?.legacyPairBackup?.halfDish?.id;
      if (backupHalfId) legacyHalfMap.set(String(backupHalfId), d);
    }
    const seen = new Set();
    const reorders = [];

    for (const ord of orders) {
      for (const raw of ord.rawItems || []) {
        const strippedKey = raw?.name ? stripHalfFullFromDishName(raw.name).normalizedKey : '';
        const match =
          (raw?.id && (byId.get(raw.id) || legacyHalfMap.get(String(raw.id)))) ||
          (raw?.name && byName.get(String(raw.name).toLowerCase())) ||
          (strippedKey && byStripped.get(strippedKey));
        if (match && match.inStockNow !== false && !seen.has(match.id)) {
          seen.add(match.id);
          const orderedPortion = raw?.portion || stripHalfFullFromDishName(raw?.name || '').role || null;
          reorders.push(orderedPortion ? { ...match, lastOrderedPortion: orderedPortion } : match);
        }
      }
      if (reorders.length >= 6) break;
    }

    return reorders;
  }, [items, orders]);

  const firstName = isLoggedIn ? userName.split(' ')[0] : (userName && userName !== 'Guest' ? userName.split(' ')[0] : 'Guest');

  const isStoreClosed = statusMode === 'closed';
  const isRush = statusMode === 'rush';
  const closedInfo = useMemo(
    () => (isStoreClosed ? (closedInfoProp || getStoreClosedDisplayInfo(storeSettings)) : null),
    [isStoreClosed, closedInfoProp, storeSettings]
  );
  const rushMins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const rushSecs = Math.max(0, rushRemainingSeconds) % 60;
  const noticeStrip = isStoreClosed && closedInfo
    ? {
        mode: closedInfo.closedMode,
        isNight: closedInfo.closedMode === 'closed_night',
        title: closedInfo.headline,
        sub: closedInfo.menuStripSub,
        badge: closedInfo.menuBadgeText,
      }
    : isRush
    ? {
        mode: 'rush_paused',
        isNight: false,
        title: 'High Kitchen Rush in Progress',
        sub: storeSettings?.pauseReason || 'Orders are temporarily paused so our chefs maintain peak quality.',
        badge: `Resumes in ${rushMins}m ${String(rushSecs).padStart(2, '0')}s`,
      }
    : null;

  return (
    <div
      className={`max-w-[1260px] mx-auto w-full px-3.5 md:px-6 space-y-4 animate-pop-in ${
        isEmbedded ? 'pt-1 pb-4 md:pt-2 md:pb-5' : 'pb-6 md:py-5'
      }`}
    >
      {/* 1. Greeting Header + Kitchen Capsule */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <div>
          <h2 className="text-[20px] md:text-[26px] font-extrabold text-[var(--taj-ink)] leading-tight">
            Hi {firstName} 👋
          </h2>
          <p className="text-[12px] md:text-[13.5px] text-[var(--taj-ink-muted)] mt-0.5 font-medium">
            Multi-Cuisine Restaurant • BBQ, Mandi, Biryani, Curries &amp; Platters.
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

      {/* Menu Closed / Pause Notice Strip */}
      {noticeStrip && (
        <div
          id="menu-closed-strip"
          role="status"
          aria-live="polite"
          className={`menu-closed-strip ${noticeStrip.isNight ? 'is-closed-night' : ''}`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <span className="menu-closed-strip-icon" id="menu-closed-strip-icon" aria-hidden="true">
              {renderStripIcon(noticeStrip.mode)}
            </span>
            <div className="min-w-0">
              <div className="menu-closed-strip-title" id="menu-closed-strip-title">
                {noticeStrip.title}
              </div>
              <div className="menu-closed-strip-sub" id="menu-closed-strip-sub">
                {noticeStrip.sub}
              </div>
            </div>
          </div>
          <div className="menu-closed-strip-badge" id="menu-closed-strip-badge">
            {noticeStrip.badge}
          </div>
        </div>
      )}

      {/* 2. Pill Search Bar + Dietary Chips */}
      <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
        <div className="flex-1 taj-pill rounded-full px-4 py-2.5 flex items-center gap-2.5">
          <Search className="w-4 h-4 text-[var(--taj-coral)] shrink-0 stroke-[2.2]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search tandoori, mandi, biryani, naan, prawns..."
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

      {/* Optional Outlet Switcher Strip (Visible only when active Food Corners exist) */}
      {outletCorners.length > 0 && typeof onSelectOutlet === 'function' && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
          {typeof onOpenCornersExplorer === 'function' && (
            <button
              type="button"
              id="menu-explore-corners-btn"
              onClick={onOpenCornersExplorer}
              className="shrink-0 px-3.5 py-1.5 rounded-full text-[11.5px] font-extrabold transition cursor-pointer border inline-flex items-center gap-1.5 bg-[#161412] text-[#FFF9F0] border-[#FDBA74]/35 hover:border-[#FF5A26] shadow-sm"
            >
              <Store className="w-3.5 h-3.5 text-[#FDBA74]" />
              <span>Explore Corners ({outletCorners.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onSelectOutlet('main')}
            className={`shrink-0 px-3.5 py-1.5 rounded-full text-[11.5px] font-extrabold transition cursor-pointer border inline-flex items-center gap-1.5 ${
              activeOutlet === 'main'
                ? 'bg-[var(--taj-pine)] text-white border-[var(--taj-pine)] shadow-sm'
                : 'bg-[var(--taj-surface)] text-[var(--taj-ink-muted)] border-[var(--taj-border)] hover:text-[var(--taj-ink)]'
            }`}
          >
            <span>🍽️ Main Kitchen</span>
          </button>
          {outletCorners.map((c) => {
            const isSelected = String(activeOutlet).toLowerCase() === String(c.id).toLowerCase();
            const isClosed = c.isOpenByCorner === false;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectOutlet(c.id)}
                className={`shrink-0 px-3.5 py-1.5 rounded-full text-[11.5px] font-extrabold transition cursor-pointer border inline-flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-[var(--taj-pine)] text-white border-[var(--taj-pine)] shadow-sm'
                    : 'bg-[var(--taj-surface)] text-[var(--taj-ink-muted)] border-[var(--taj-border)] hover:text-[var(--taj-ink)]'
                }`}
              >
                <span>{c.name}</span>
                {isClosed && (
                  <span className={`text-[9.5px] px-1.5 py-0.5 rounded-full ${isSelected ? 'bg-white/20 text-white' : 'bg-[#FEE2E2] text-[#991B1B]'}`}>
                    Closed
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 3. Categories Strip */}
      {categories.length > 0 && (
        <div className="-mx-3.5 md:-mx-6">
          <CategoryStrip
            categories={categories}
            activeCategory={activeCategory}
            onSelectCategory={onSelectCategory}
            onOpenAllCategories={onOpenCategoriesModal}
          />
        </div>
      )}

      {/* 4. Real Order Reorder Strip (returning customers only) */}
      {!activeCategory && !searchQuery.trim() && dietFilter === 'All' && highlightItems.length > 0 && (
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
              {highlightItems.length} dishes
            </span>
          </div>

          <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {highlightItems.map((dish) => {
              const qty = getCartQtyForDish(dish.id);
              const pv = normalizePortionVariants(dish.portionVariants ?? dish.portion_variants);
              const hasHalfFull = Boolean(pv && pv.enabled);
              const hasVariants = hasHalfFull || (Array.isArray(dish.portions) && dish.portions.length > 1);
              const displayPrice = hasHalfFull
                ? (resolveDishPortion(dish, dish.lastOrderedPortion || '', '', { preferInStock: true })?.portion?.price ?? resolveDishDefaultPrice(dish))
                : dish.price;
              return (
                <div
                  key={dish.id}
                  onClick={() => onSelectDish(dish)}
                  className="w-[208px] md:w-[236px] shrink-0 taj-surface rounded-2xl p-2 flex items-center gap-2.5 cursor-pointer hover:opacity-95 transition"
                >
                  <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-[var(--taj-border)]/70">
                    <DishImage
                      src={dish.image}
                      alt={dish.name}
                      tint={dish.tint}
                      iconClassName="w-4 h-4 text-[var(--taj-ink-muted)]/60"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] font-bold text-[var(--taj-ink)] truncate">
                      {dish.name}
                    </p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-[11.5px] font-extrabold text-[var(--taj-ink)] tabular-nums">
                        ₹{Number(displayPrice || 0).toFixed(0)}{hasVariants ? '+' : ''}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (hasHalfFull) {
                            const targetPortion = resolveDishPortion(dish, dish.lastOrderedPortion || '', '', { preferInStock: true })?.portion;
                            onSelectDish(dish, targetPortion ? { ...targetPortion, id: targetPortion.key, isUnifiedPortion: true } : null);
                          } else if (hasVariants) {
                            onSelectDish(dish, dish.portions[0]);
                          } else {
                            onQuickAdd(dish);
                          }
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
      <div className="flex items-center justify-between gap-2 text-[11.5px] font-bold text-[var(--taj-ink-muted)]">
        <div className="flex items-center gap-2">
          <span>
            {loading && items.length === 0
              ? 'Loading live kitchen menu...'
              : `Showing ${filteredItems.length} ${filteredItems.length === 1 ? 'dish' : 'dishes'} across ${groupedSections.length} ${groupedSections.length === 1 ? 'category' : 'categories'}`}
          </span>
          {activeCategory && (
            <button
              type="button"
              onClick={() => onSelectCategory(null)}
              className="px-2.5 py-0.5 rounded-full taj-pill text-[10.5px] font-extrabold text-[var(--taj-pine)] cursor-pointer"
            >
              Show All Categories
            </button>
          )}
        </div>
        <span className="hidden sm:inline text-[var(--taj-coral)]">Tap card for options &amp; details</span>
      </div>

      {/* 6. Loading / Error / Empty / Live Categorized Menu */}
      {loading && items.length === 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="taj-surface rounded-[22px] p-2.5 space-y-2.5 animate-pulse">
              <div className="rounded-[16px] aspect-[4/3.6] bg-[var(--taj-surface-soft)]" />
              <div className="h-4 w-3/4 rounded bg-[var(--taj-surface-soft)]" />
              <div className="h-3 w-1/2 rounded bg-[var(--taj-surface-soft)]" />
              <div className="h-8 rounded-full bg-[var(--taj-surface-soft)]" />
            </div>
          ))}
        </div>
      ) : error && items.length === 0 ? (
        <div className="taj-surface rounded-[24px] p-8 text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-[#DC2626] mx-auto" />
          <p className="text-[14px] font-extrabold text-[var(--taj-ink)]">{error}</p>
          {onRetryMenu && (
            <button
              type="button"
              onClick={onRetryMenu}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Menu</span>
            </button>
          )}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="taj-surface rounded-[24px] p-8 text-center">
          <p className="text-[14px] font-extrabold text-[var(--taj-ink)]">
            {items.length === 0 ? 'Kitchen menu has no dishes configured yet' : 'No dishes matched your filter'}
          </p>
          {items.length > 0 && (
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
          )}
        </div>
      ) : (
        <div className="space-y-7">
          {groupedSections.map((section) => (
            <section key={section.id} id={`menu-cat-${section.id}`} className="space-y-3">
              <div className="flex items-end justify-between gap-2 pb-1.5 border-b border-[var(--taj-border)]">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[17px] leading-none" aria-hidden="true">
                      {section.emoji}
                    </span>
                    <h3 className="text-[16px] md:text-[18px] font-extrabold text-[var(--taj-ink)] leading-tight">
                      {section.name}
                    </h3>
                    {section.id === 'mandi' && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-plum)] text-[10px] font-extrabold">
                        🎁 Complimentary 500 ml cold drink
                      </span>
                    )}
                    {section.id === 'seafood-seasonal' && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#E0F2FE] text-[#0369A1] text-[10px] font-extrabold">
                        Seasonal Availability
                      </span>
                    )}
                  </div>
                  {section.subtitle && section.id !== 'mandi' && (
                    <p className="text-[11px] font-semibold text-[var(--taj-ink-muted)] mt-0.5">
                      {section.subtitle}
                    </p>
                  )}
                </div>
                <span className="text-[11px] font-extrabold text-[var(--taj-ink-muted)] shrink-0">
                  {section.items.length} {section.items.length === 1 ? 'item' : 'items'}
                </span>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-4">
                {section.items.map((dish) => (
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
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
