import React from 'react';
import { MapPin, Clock, Sparkles, Phone, Info } from 'lucide-react';
import { sanitizeHrefOrSrc } from '../../securityUtils';

export function StoreFooter({ selectedBranch, statusMode, openTime, closeTime, onNavigate, onNavigatePath }) {
  const goPath = (path) => {
    if (typeof onNavigatePath === 'function') {
      onNavigatePath(path);
    } else if (typeof window !== 'undefined') {
      window.location.href = path;
    }
  };

  const policies = Array.isArray(selectedBranch?.menuPolicies) ? selectedBranch.menuPolicies : [];
  const safeBranchMapUrl = selectedBranch?.mapUrl ? sanitizeHrefOrSrc(selectedBranch.mapUrl, '') : '';

  return (
    <footer className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pt-4 pb-8">
      <div className="taj-surface rounded-[24px] p-5 md:p-7 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[17px] font-extrabold text-[var(--taj-ink)]">SMM</span>
              <span className="font-editorial italic font-bold text-[19px] text-[var(--taj-coral)]">
                Taj Imperia
              </span>
              <span className="text-[11px] font-bold text-[var(--taj-ink-muted)]">
                • {selectedBranch?.restaurantType || 'Multi-Cuisine Restaurant'}
              </span>
              <span className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[10px] font-extrabold text-[var(--taj-ink)]">
                <Sparkles className="w-3 h-3 text-[var(--taj-coral)]" />
                {statusMode === 'open' ? 'Open Now' : statusMode === 'rush' ? 'High Rush' : 'Closed'}
              </span>
            </div>
            {safeBranchMapUrl ? (
              <a
                href={safeBranchMapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11.5px] text-[var(--taj-ink-muted)] hover:text-[var(--taj-pine)] flex items-center gap-1.5 transition"
              >
                <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
                <span>{selectedBranch.fullAddress || selectedBranch.label}</span>
              </a>
            ) : (
              <p className="text-[11.5px] text-[var(--taj-ink-muted)] flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
                <span>{selectedBranch.fullAddress || selectedBranch.label}</span>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--taj-ink-muted)]">
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--taj-pine)] shrink-0" />
                <span>Kitchen Hours: {openTime} – {closeTime}</span>
              </span>
              {selectedBranch.phone && (
                <a
                  href={`tel:${selectedBranch.phone.replace(/\s+/g, '')}`}
                  className="flex items-center gap-1 hover:text-[var(--taj-pine)] font-semibold"
                >
                  <Phone className="w-3 h-3 text-[var(--taj-coral)]" />
                  <span>{selectedBranch.phone}</span>
                </a>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: 'Explore Menu', tab: 'menu' },
              { label: 'Offers & Perks', tab: 'offers' },
              { label: 'My Profile', tab: 'profile' },
            ].map((item) => (
              <button
                key={item.tab}
                type="button"
                onClick={() => onNavigate(item.tab)}
                className="px-4 py-2 rounded-full taj-pill text-[11.5px] font-bold text-[var(--taj-ink)] hover:border-[var(--taj-pine)] cursor-pointer transition"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {policies.length > 0 && (
          <div className="pt-4 border-t border-[var(--taj-border)] space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink)]">
              <Info className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
              <span>Restaurant Guidelines &amp; Menu Policies</span>
            </div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[11px] text-[var(--taj-ink-muted)]">
              {policies.map((policy) => (
                <li key={policy} className="flex items-start gap-1.5">
                  <span className="text-[var(--taj-coral)] font-bold">•</span>
                  <span>{policy}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="pt-4 border-t border-[var(--taj-border)] flex flex-wrap items-center justify-between gap-3 text-[11px] text-[var(--taj-ink-muted)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {[
              { label: 'About Us', path: '/about' },
              { label: 'Pricing', path: '/pricing' },
              { label: 'Terms', path: '/terms' },
              { label: 'Privacy Policy', path: '/privacy' },
              { label: 'Refunds', path: '/refund' },
              { label: 'Shipping & Delivery', path: '/shipping' },
              { label: 'Contact', path: '/contact' },
              { label: 'Delete Account', path: '/delete-account' },
            ].map((link) => (
              <a
                key={link.path}
                href={link.path}
                onClick={(e) => {
                  e.preventDefault();
                  goPath(link.path);
                }}
                className="font-semibold hover:text-[var(--taj-pine)] transition"
              >
                {link.label}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-3">
            {[
              { label: 'Kitchen Portal', path: '/admin' },
              { label: 'Rider', path: '/delivery' },
              { label: 'Partner', path: '/corner' },
            ].map((portal) => (
              <a
                key={portal.path}
                href={portal.path}
                onClick={(e) => {
                  e.preventDefault();
                  goPath(portal.path);
                }}
                className="text-[10.5px] font-bold px-2.5 py-1 rounded-full taj-pill hover:border-[var(--taj-coral)] transition"
              >
                {portal.label}
              </a>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
