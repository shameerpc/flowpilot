import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Globe, CreditCard, ScrollText, Shield, UserCircle, LogOut, Menu, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../context/useAuth';
import { LogoMark } from '../components/ui/Logo';

const navItems = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/websites', label: 'Websites', icon: Globe },
  { to: '/subscription', label: 'Subscription', icon: CreditCard },
  { to: '/audit-logs', label: 'Activity Logs', icon: ScrollText },
  { to: '/profile', label: 'Profile', icon: UserCircle },
];

const DRAWER_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function SidebarContent({ onNavigate, onLogout, isLoggingOut, user, onCloseMobile }) {
  return (
    <div className="flex h-full flex-col bg-[#111827] text-gray-300">
      <div className="flex h-14 items-center justify-between gap-2.5 border-b border-white/10 px-4">
        <div className="flex items-center gap-2.5">
          <LogoMark size="sm" />
          <span className="text-[15px] font-semibold tracking-tight text-white">FlowPilot</span>
        </div>
        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="inline-flex items-center justify-center rounded-md p-1.5 text-gray-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <nav className="flex-1 space-y-0.5 px-2 py-4" aria-label="Main navigation">
        <p className="px-2 pb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-gray-500">
          Workspace
        </p>
        {navItems.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={onNavigate}
            className={({ isActive }) =>
              `group flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 ${
                isActive
                  ? 'bg-white/10 text-white'
                  : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-100'
              }`
            }
          >
            {({ isActive }) => (
              <>
                <Icon
                  className={`h-4 w-4 shrink-0 ${isActive ? 'text-brand-500' : 'text-gray-500 group-hover:text-gray-300'}`}
                  aria-hidden="true"
                />
                <span className="truncate">{label}</span>
              </>
            )}
          </NavLink>
        ))}

        {user?.role === 'admin' ? (
          <>
            <p className="px-2 pb-2 pt-5 text-[10px] font-semibold uppercase tracking-[0.08em] text-gray-500">
              Administration
            </p>
            <NavLink
              to="/admin"
              onClick={onNavigate}
              className={({ isActive }) =>
                `group flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 ${
                  isActive
                    ? 'bg-white/10 text-white'
                    : 'text-gray-400 hover:bg-white/[0.06] hover:text-gray-100'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Shield
                    className={`h-4 w-4 shrink-0 ${isActive ? 'text-brand-500' : 'text-gray-500 group-hover:text-gray-300'}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">Admin Console</span>
                </>
              )}
            </NavLink>
          </>
        ) : null}
      </nav>

      <div className="border-t border-white/10 p-3">
        <div className="mb-2 flex items-center gap-2.5 rounded-md px-2 py-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-700 text-xs font-semibold text-gray-200">
            {(user?.name || user?.email || 'U').charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-gray-100">{user?.name || 'User'}</p>
            <p className="truncate text-[11px] text-gray-500">{user?.email || ''}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          disabled={isLoggingOut}
          className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium text-gray-400 transition-colors hover:bg-white/[0.06] hover:text-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          {isLoggingOut ? 'Signing out...' : 'Sign out'}
        </button>
      </div>
    </div>
  );
}

export default function DashboardLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const menuButtonRef = useRef(null);
  const mobileDrawerRef = useRef(null);
  const wasMobileOpenRef = useRef(false);

  // Close on Escape, trap focus inside the mobile drawer, and restore focus to the menu trigger.
  useEffect(() => {
    if (!mobileOpen) {
      if (wasMobileOpenRef.current) {
        wasMobileOpenRef.current = false;
        menuButtonRef.current?.focus();
      }
      return undefined;
    }

    wasMobileOpenRef.current = true;
    const drawerEl = mobileDrawerRef.current;
    if (drawerEl) {
      const focusable = Array.from(drawerEl.querySelectorAll(DRAWER_FOCUSABLE_SELECTOR));
      if (focusable.length > 0) focusable[0].focus();
      else drawerEl.focus();
    }

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
        return;
      }

      if (e.key === 'Tab' && drawerEl) {
        const focusable = Array.from(drawerEl.querySelectorAll(DRAWER_FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !drawerEl.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !drawerEl.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.addEventListener('keydown', onKeyDown);
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logout();
      toast.success('Signed out.');
      navigate('/login', { replace: true });
    } finally {
      // logout() already clears local session; if API call failed the user is still signed out locally.
      setIsLoggingOut(false);
      setMobileOpen(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <div className="mx-auto flex min-h-screen max-w-[1680px]">
        {/* Desktop sidebar */}
        <aside className="hidden w-[240px] shrink-0 border-r border-gray-800 lg:block" aria-label="Workspace sidebar">
          <div className="sticky top-0 h-screen">
            <SidebarContent
              onNavigate={() => {}}
              onLogout={handleLogout}
              isLoggingOut={isLoggingOut}
              user={user}
            />
          </div>
        </aside>

        {/* Mobile sidebar */}
        {mobileOpen ? (
          <div
            className="fixed inset-0 z-40 lg:hidden"
            aria-modal="true"
            role="dialog"
            aria-label="Navigation menu"
          >
            <button
              type="button"
              tabIndex={-1}
              className="absolute inset-0 bg-gray-900/40"
              aria-label="Close menu"
              onClick={() => setMobileOpen(false)}
            />
            <aside
              id="mobile-sidebar"
              ref={mobileDrawerRef}
              tabIndex={-1}
              className="absolute inset-y-0 left-0 w-[280px] max-w-[85vw] border-r border-gray-800 shadow-lg focus:outline-none"
            >
              <SidebarContent
                onNavigate={() => setMobileOpen(false)}
                onCloseMobile={() => setMobileOpen(false)}
                onLogout={handleLogout}
                isLoggingOut={isLoggingOut}
                user={user}
              />
            </aside>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-gray-200 bg-white px-4 sm:px-6">
            <div className="flex items-center gap-3">
              <button
                ref={menuButtonRef}
                type="button"
                className="inline-flex items-center justify-center rounded-md border border-gray-200 p-1.5 text-gray-600 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/30 lg:hidden"
                onClick={() => setMobileOpen((v) => !v)}
                aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
                aria-expanded={mobileOpen}
                aria-controls="mobile-sidebar"
              >
                {mobileOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
              </button>
              <div className="flex items-center gap-2 lg:hidden">
                <LogoMark size="sm" />
                <span className="text-sm font-semibold text-gray-900">FlowPilot</span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="hidden text-right sm:block">
                <p className="text-[13px] font-medium text-gray-900">{user?.name || 'User'}</p>
                <p className="text-[11px] capitalize text-gray-500">{user?.role || 'user'}</p>
              </div>
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-100 text-xs font-semibold text-gray-700 ring-1 ring-inset ring-gray-200">
                {(user?.name || user?.email || 'U').charAt(0).toUpperCase()}
              </div>
            </div>
          </header>

          <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
            <div className="mx-auto w-full max-w-6xl">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
