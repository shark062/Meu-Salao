import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Elemento #root não encontrado.');
createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// PWA: service worker network-first apenas em produção.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* app funciona normalmente sem o service worker */
    });
  });
}
