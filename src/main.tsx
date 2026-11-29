import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ToastProvider } from './components/Toast'
import './index.css' // <-- THIS IS CRITICAL

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <App />
      </ToastProvider>
    </ErrorBoundary>
  </React.StrictMode>,
)
// M11: register the offline service worker (public/sw.js). Registration is
// best-effort and never blocks startup; failure is logged, not thrown.
// NOTE: unverified at runtime here (no live build served in this task) —
// see report. firebase-messaging-sw.js is NOT created: fcm.service.ts
// calls getToken() with no serviceWorkerRegistration, so Firebase uses its
// default registration; adding a hand-written FCM SW without the matching
// firebase-messaging initialisation would break, not fix, push.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker registration failed:', err);
    });
  });
}
