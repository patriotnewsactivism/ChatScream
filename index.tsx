import "./index.css";
import React, { Suspense, lazy, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import ChunkErrorBoundary from './components/ChunkErrorBoundary';
import ErrorBoundary from './components/ErrorBoundary';
import { setUser as setSentryUser } from './services/sentry';
import LandingPage from './pages/LandingPage';
import AuthPage from './pages/AuthPage';
import ProtectedRoute from './components/ProtectedRoute';
import PWAInstallPrompt from './components/PWAInstallPrompt';
import PWAUpdateBanner from './components/PWAUpdateBanner';
import OfflineIndicator from './components/OfflineIndicator';
import { registerServiceWorker, requestPersistentStorage, subscribeBroadcastLive } from './services/pwa';
import RecordingLibraryShortcut from './components/RecordingLibraryShortcut';
import { initNativeBridge } from './services/nativeBridge';

const PricingPage = lazy(() => import('./pages/PricingPage'));
const Studio = lazy(() => import('./App'));
const CreatorDashboard = lazy(() => import('./pages/CreatorDashboard'));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage'));
const RecordingsPage = lazy(() => import('./pages/RecordingsPage'));
const JournalismPage = lazy(() => import('./pages/JournalismPage'));
const AdminPage = lazy(() => import('./pages/AdminPage'));
const AccountPage = lazy(() => import('./pages/AccountPage'));
const SubscriptionPage = lazy(() => import('./pages/SubscriptionPage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));
const SupportPage = lazy(() => import('./pages/SupportPage'));
const PrivacyPage = lazy(() => import('./pages/PrivacyPage'));
const DocsPage = lazy(() => import('./pages/DocsPage'));
const OAuthCallback = lazy(() => import('./pages/OAuthCallback'));
const GuestPage = lazy(() => import('./pages/GuestPage'));
const DirectorRemotePage = lazy(() => import('./pages/DirectorRemote'));
const ScreamPage = lazy(() => import('./pages/ScreamPage'));
const ThankYouPage = lazy(() => import('./pages/ThankYouPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const PrivacyPolicyPage = lazy(() => import('./pages/PrivacyPolicyPage'));
const TermsPage = lazy(() => import('./pages/TermsPage'));
const CookiePolicyPage = lazy(() => import('./pages/CookiePolicyPage'));
const AboutPage = lazy(() => import('./pages/AboutPage'));
const BlogPage = lazy(() => import('./pages/BlogPage'));
const CareersPage = lazy(() => import('./pages/CareersPage'));
const ContactPage = lazy(() => import('./pages/ContactPage'));

const PageLoader: React.FC = () => {
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="min-h-screen bg-dark-900 flex items-center justify-center">
      <div className="text-center">
        <div className="w-12 h-12 border-4 border-brand-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-lg font-bold text-white mb-1">
          Chat<span className="text-brand-400">Scream</span>
        </p>
        {slow ? (
          <p className="text-sm text-gray-500 max-w-xs mx-auto">
            Taking a moment... If this persists,{' '}
            <button className="underline text-brand-400" onClick={() => window.location.reload()}>
              refresh the page
            </button>
            .
          </p>
        ) : (
          <p className="text-gray-500 text-sm">Loading studio...</p>
        )}
      </div>
    </div>
  );
};

const SentryUserProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();

  useEffect(() => {
    if (user) {
      setSentryUser({
        id: user.uid,
        email: user.email || undefined,
        username: user.displayName || undefined,
      });
    } else {
      setSentryUser({});
    }
  }, [user]);

  return <>{children}</>;
};

const AppRouter: React.FC = () => {
  return (
    <ChunkErrorBoundary>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/pricing" element={<PricingPage />} />
          <Route path="/login" element={<AuthPage />} />
          <Route path="/signup" element={<AuthPage />} />
          <Route path="/reset-password" element={<AuthPage />} />
          <Route path="/oauth/callback" element={<OAuthCallback />} />
          <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/cookie-policy" element={<CookiePolicyPage />} />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/blog" element={<BlogPage />} />
          <Route path="/careers" element={<CareersPage />} />
          <Route path="/contact" element={<ContactPage />} />

          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <CreatorDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/onboarding"
            element={
              <ProtectedRoute>
                <OnboardingPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/recordings"
            element={
              <ProtectedRoute>
                <RecordingsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/journalism"
            element={
              <ProtectedRoute>
                <JournalismPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/studio"
            element={
              <ProtectedRoute>
                <Studio />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute>
                <AdminPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/account"
            element={
              <ProtectedRoute>
                <AccountPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/subscription"
            element={
              <ProtectedRoute>
                <SubscriptionPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team"
            element={
              <ProtectedRoute>
                <TeamPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/support"
            element={
              <ProtectedRoute>
                <SupportPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/privacy"
            element={
              <ProtectedRoute>
                <PrivacyPage />
              </ProtectedRoute>
            }
          />
          <Route path="/docs" element={<DocsPage />} />

          <Route path="/guest/:roomId" element={<GuestPage />} />
          <Route path="/director" element={<DirectorRemotePage />} />
          <Route path="/scream/:streamerUid" element={<ScreamPage />} />
          <Route path="/thank-you" element={<ThankYouPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </ChunkErrorBoundary>
  );
};

const App: React.FC = () => {
  // Service-worker update state: set when a new worker finishes
  // installing and is waiting. It is NEVER applied automatically —
  // the banner below only offers it while the studio is not live.
  const [swUpdateAvailable, setSwUpdateAvailable] = useState(false);
  // Live state reported by the Studio (App.tsx) via services/pwa.ts —
  // the banner must hide while a broadcast is live, wherever it renders.
  const [broadcastLive, setBroadcastLiveState] = useState(false);

  useEffect(() => {
    // Production PWA worker (no-op in Vite dev and without SW support).
    // Also asks the storage manager to persist IndexedDB/localStorage
    // so Android is far less likely to evict saved projects and media.
    const unregister = registerServiceWorker({
      onUpdateAvailable: () => setSwUpdateAvailable(true),
    });
    void requestPersistentStorage();
    const unsubscribeLive = subscribeBroadcastLive(setBroadcastLiveState);
    return () => {
      unregister();
      unsubscribeLive();
    };
  }, []);

  // Native Android container (Phase 2 item 8): warm the native bridge
  // once at startup — capability probe (encoders, thermal, cameras).
  // No-op on web.
  useEffect(() => {
    void initNativeBridge();
  }, []);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          <SentryUserProvider>
            <AppRouter />
            <RecordingLibraryShortcut />
            <PWAInstallPrompt />
            <OfflineIndicator />
            <PWAUpdateBanner
              updateAvailable={swUpdateAvailable}
              broadcastLive={broadcastLive}
              onDismiss={() => setSwUpdateAvailable(false)}
            />
          </SentryUserProvider>
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
};

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
