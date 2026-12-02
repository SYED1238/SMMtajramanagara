import React from 'react';

/**
 * Adaptive application container:
 * - Mobile (< 768px): edge-to-edge 100dvh frame with docked floating Savera navbar.
 * - Desktop (>= 768px): full-bleed responsive storefront with natural page scroll.
 */
export function AppShell({ children }) {
  return (
    <div className="w-full h-[100dvh] md:h-auto md:min-h-screen bg-[var(--taj-bg)] text-[var(--taj-ink)] flex flex-col relative overflow-hidden md:overflow-visible transition-colors duration-300">
      {children}
    </div>
  );
}
