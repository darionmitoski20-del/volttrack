import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Home, MapPin, Menu, MessageSquare, Plus, Sparkles, Users, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/features/auth/AuthProvider';
import { mobileNavFor, type NavItem } from './nav';
import { ChatBadge } from '@/components/chat/ChatBadge';
import { AddHoursModal } from '@/components/forms/AddHoursModal';

type Tab = { to: string; label: string; icon: React.ComponentType<{ className?: string }>; end?: boolean; badge?: boolean };

const OWNER_TABS: Tab[] = [
  { to: '/app', label: 'Home', icon: Home, end: true },
  { to: '/app/job-sites', label: 'Job sites', icon: MapPin },
  { to: '/app/employees', label: 'Crew', icon: Users },
  { to: '/app/ask', label: 'Ask Volt', icon: Sparkles },
];
const EMPLOYEE_LEFT: Tab[] = [
  { to: '/me', label: 'Home', icon: Home, end: true },
  { to: '/me/ask', label: 'Ask Volt', icon: Sparkles },
];
const EMPLOYEE_RIGHT: Tab[] = [
  { to: '/me/chat', label: 'Chat', icon: MessageSquare, badge: true },
];

/** Phone bottom bar: 4–5 big targets, everything else under "More". */
export function MobileNav() {
  const { role } = useAuth();
  const isEmployee = role === 'employee';
  const items = mobileNavFor(role ?? 'employee');
  const [showAddHours, setShowAddHours] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMoreOpen(false), [pathname]);

  const inBar = new Set((isEmployee ? [...EMPLOYEE_LEFT, ...EMPLOYEE_RIGHT] : OWNER_TABS).map((t) => t.to));
  const rest = items.filter((i) => !inBar.has(i.to));
  if (isEmployee && !rest.some((i) => i.to === '/me/profile')) rest.push({ to: '/me/profile', label: 'Profile', icon: Users });
  if (!isEmployee && !rest.some((i) => i.to === '/app/profile')) rest.push({ to: '/app/profile', label: 'Profile', icon: Users });
  const moreActive = rest.some((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));

  return (
    <>
      <nav
        className="sticky bottom-0 z-30 border-t border-[#eceef3] bg-white lg:hidden"
        aria-label="Primary"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="grid h-[68px] grid-cols-5 items-start pt-2">
          {isEmployee ? (
            <>
              {EMPLOYEE_LEFT.map((t) => <BottomLink key={t.to} tab={t} />)}
              <div className="flex justify-center">
                <button
                  onClick={() => setShowAddHours(true)}
                  aria-label="Add work hours"
                  className="-mt-6 grid h-[58px] w-[58px] place-items-center rounded-full bg-navy-900 text-volt-500 shadow-[0_8px_20px_rgba(15,31,58,0.3)] transition-transform active:scale-95"
                >
                  <Plus className="h-7 w-7" strokeWidth={2.6} />
                </button>
              </div>
              {EMPLOYEE_RIGHT.map((t) => <BottomLink key={t.to} tab={t} />)}
            </>
          ) : (
            OWNER_TABS.map((t) => <BottomLink key={t.to} tab={t} />)
          )}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={cn('flex flex-col items-center gap-1 text-[11px]', moreActive ? 'font-semibold text-navy-900' : 'font-medium text-[#8a93a6]')}
          >
            <Menu className="h-6 w-6" />
            More
          </button>
        </div>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end lg:hidden" role="dialog" aria-modal="true" aria-label="More">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-navy-900/40" onClick={() => setMoreOpen(false)} />
          <div className="relative max-h-[80vh] overflow-y-auto rounded-t-[26px] bg-[#f6f7fb] px-4 pb-6 pt-3" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-navy-200" />
            <div className="mb-3 flex items-center justify-between px-1">
              <h2 className="text-xl font-extrabold text-ink">More</h2>
              <button type="button" onClick={() => setMoreOpen(false)} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full bg-white text-ink-muted"><X className="h-5 w-5" /></button>
            </div>
            <div className="overflow-hidden rounded-[20px] bg-white">
              {rest.map((i, k) => <MoreRow key={i.to} item={i} first={k === 0} />)}
            </div>
          </div>
        </div>
      )}

      {isEmployee && (
        <AddHoursModal open={showAddHours} onClose={() => setShowAddHours(false)} />
      )}
    </>
  );
}

function MoreRow({ item, first }: { item: NavItem; first: boolean }) {
  return (
    <Link to={item.to} className={cn('flex items-center justify-between px-4 py-[15px] text-base font-medium text-ink active:bg-navy-50', !first && 'border-t border-[#f0f2f6]')}>
      {item.label}
      <span className="text-xl text-ink-subtle">›</span>
    </Link>
  );
}

function BottomLink({ tab }: { tab: Tab }) {
  const Icon = tab.icon;
  return (
    <NavLink
      to={tab.to}
      end={tab.end}
      className={({ isActive }) =>
        cn('flex flex-col items-center gap-1 text-[11px]', isActive ? 'font-semibold text-navy-900' : 'font-medium text-[#8a93a6]')
      }
    >
      <span className="relative">
        <Icon className="h-6 w-6" />
        {tab.badge && <ChatBadge />}
      </span>
      {tab.label}
    </NavLink>
  );
}
