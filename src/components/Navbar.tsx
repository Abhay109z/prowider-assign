import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useAuth } from './AuthContext.tsx';

export type AppRoute = '/request-service' | '/dashboard' | '/test-tools' | '/docs';

interface NavbarProps {
  currentPath: AppRoute;
  onNavigate: (path: AppRoute) => void;
}

const NAV_ITEMS: Array<{ label: string; path: AppRoute }> = [
  { label: 'Request Service', path: '/request-service' },
  { label: 'Dashboard', path: '/dashboard' },
  { label: 'Test Tools', path: '/test-tools' },
  { label: 'Documentation', path: '/docs' },
];

export function Navbar({ currentPath, onNavigate }: NavbarProps) {
  const { user, isAdmin, signIn, signOutUser, signInLoading } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleNav = (path: AppRoute) => {
    onNavigate(path);
    setMobileOpen(false);
  };

  return (
    <header className="sticky top-0 z-30 bg-surface border-b border-line">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element brand wordmark */}
        <a
          href="/request-service"
          onClick={(e) => {
            e.preventDefault();
            handleNav('/request-service');
          }}
          className="font-display text-lg font-bold tracking-tight text-brand whitespace-nowrap shrink-0"
        >
          Prowider
        </a>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="hidden md:flex items-center gap-7" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const active = currentPath === item.path;
            return (
              <a
                key={item.path}
                href={item.path}
                onClick={(e) => {
                  e.preventDefault();
                  handleNav(item.path);
                }}
                className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                  active
                    ? 'text-ink border-brand'
                    : 'text-ink-muted border-transparent hover:text-ink hover:border-line-strong'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="hidden md:flex items-center gap-3 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={() => void signOutUser()}
              title={`Signed in as ${user.email}${isAdmin ? ' (Admin)' : ''}`}
              className="px-4 py-2 text-xs font-medium text-ink bg-surface-muted border border-line rounded-md hover:border-line-strong transition-colors whitespace-nowrap shrink-0"
            >
              Sign Out
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void signIn()}
              disabled={signInLoading}
              className="px-4 py-2 text-xs font-medium text-white bg-brand rounded-md hover:bg-brand-hover disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {signInLoading ? 'Signing in...' : 'Admin Sign In'}
            </button>
          )}
        </div>

        {/* Mobile menu trigger */}
        <button
          type="button"
          className="md:hidden p-2 text-ink-secondary hover:text-ink rounded-md"
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMobileOpen((prev) => !prev)}
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="md:hidden border-t border-line bg-surface px-4 py-3 space-y-2">
          {NAV_ITEMS.map((item) => {
            const active = currentPath === item.path;
            return (
              <a
                key={item.path}
                href={item.path}
                onClick={(e) => {
                  e.preventDefault();
                  handleNav(item.path);
                }}
                className={`block py-2 text-sm font-medium ${
                  active ? 'text-brand font-semibold' : 'text-ink-secondary'
                }`}
              >
                {item.label}
              </a>
            );
          })}
          <div className="pt-2 border-t border-line">
            {user ? (
              <button
                type="button"
                onClick={() => {
                  void signOutUser();
                  setMobileOpen(false);
                }}
                className="w-full py-2 text-sm font-medium text-ink bg-surface-muted border border-line rounded-md"
              >
                Sign Out ({user.email})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  void signIn();
                  setMobileOpen(false);
                }}
                disabled={signInLoading}
                className="w-full py-2 text-sm font-medium text-white bg-brand rounded-md"
              >
                {signInLoading ? 'Signing in...' : 'Admin Sign In'}
              </button>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
