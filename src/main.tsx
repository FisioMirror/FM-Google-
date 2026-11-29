import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import App from './App.tsx';
import i18n from './i18n';
import './index.css';
import './styles/globals.css';
import { talkBack } from './lib/talkback';
import { registerAppServiceWorker } from './lib/registerServiceWorker';

// Initialize accessibility services on app boot
talkBack.init();

if (typeof window !== 'undefined') {
  window.addEventListener('load', () => {
    void registerAppServiceWorker();
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>
  </StrictMode>
);
