import { useEffect, useState } from 'react';
import { AuthProvider } from './components/AuthContext.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Navbar, type AppRoute } from './components/Navbar.tsx';
import { RequestServicePage } from './pages/RequestServicePage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { TestToolsPage } from './pages/TestToolsPage.tsx';
import { DocsPage } from './pages/DocsPage.tsx';

function normalizeRoute(pathname: string): AppRoute {
  const cleaned = pathname.replace(/\/+$/, '') || '/';
  if (cleaned === '/dashboard') return '/dashboard';
  if (cleaned === '/test-tools') return '/test-tools';
  if (cleaned === '/docs') return '/docs';
  return '/request-service';
}

function AppShell() {
  const [route, setRoute] = useState<AppRoute>(() => normalizeRoute(window.location.pathname));

  useEffect(() => {
    const onPopState = () => {
      setRoute(normalizeRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleNavigate = (nextPath: AppRoute) => {
    if (nextPath !== window.location.pathname) {
      window.history.pushState({}, '', nextPath);
    }
    setRoute(nextPath);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  return (
    <div className="min-h-screen flex flex-col bg-canvas text-ink">
      <Navbar currentPath={route} onNavigate={handleNavigate} />
      <div className="flex-1">
        {route === '/request-service' && (
          <RequestServicePage onNavigate={handleNavigate} />
        )}
        {route === '/dashboard' && <DashboardPage onNavigate={handleNavigate} />}
        {route === '/test-tools' && <TestToolsPage />}
        {route === '/docs' && <DocsPage />}
      </div>
      <footer className="border-t border-line bg-surface mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-ink-muted">
          <span>Prowider — Lead Generation & Automatic Distribution Platform</span>
          <span>
            <button
              type="button"
              onClick={() => handleNavigate('/request-service')}
              className="hover:text-ink"
            >
              Request Service
            </button>
            <span className="mx-2">·</span>
            <button
              type="button"
              onClick={() => handleNavigate('/dashboard')}
              className="hover:text-ink"
            >
              Dashboard
            </button>
            <span className="mx-2">·</span>
            <button
              type="button"
              onClick={() => handleNavigate('/test-tools')}
              className="hover:text-ink"
            >
              Test Tools
            </button>
            <span className="mx-2">·</span>
            <button
              type="button"
              onClick={() => handleNavigate('/docs')}
              className="hover:text-ink"
            >
              Documentation
            </button>
          </span>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
