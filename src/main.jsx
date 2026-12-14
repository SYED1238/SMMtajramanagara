import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.jsx';

if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  });
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App onNavigatePath={(path) => { window.location.href = path; }} />
  </StrictMode>
);

if (typeof window !== 'undefined') {
  // oxlint-disable-next-line no-underscore-dangle
  window.__smmAppBooted = true;
  try {
    const cleanParams = new URLSearchParams(window.location.search);
    if (cleanParams.has('_fresh')) {
      cleanParams.delete('_fresh');
      const nextSearch = cleanParams.toString();
      const cleanUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + (window.location.hash || '');
      window.history.replaceState(window.history.state, '', cleanUrl);
    }
    if (window.sessionStorage) {
      window.sessionStorage.removeItem('smm_boot_recovery_state');
    }
  } catch {}
}
