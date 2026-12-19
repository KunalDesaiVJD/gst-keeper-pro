// More (phone app, Phase 0; PShNav board 1): the sidebar as a grouped
// directory. The same nav list as the sidebar (useSidebarNavItems), so an
// employee sees only the screens their role opens and a duty-gated entry only
// with its duty; Settings and Sign out at the bottom. A client login reaches
// it as its Profile tab: its own screens, profile and password, Sign out.
// This device (Phase 6, PStAccount board 3): Face ID / fingerprint passkeys
// (everyone) and phone notifications (staff: what is sent is staff work).
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut, Settings, UserRound } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { NAV_GROUPS, getRoleLabel, useSidebarNavItems, type NavItem } from '@/components/layout/Sidebar';
import { ListGroup, ListRow, PhonePage } from '@/components/phone';
import { PushToggle } from '@/components/auth/PushToggle';
import { PasskeyManager } from '@/components/auth/PasskeyManager';

/** Staff tab destinations (PhoneShell): Home, My work, Clients, Notices. */
const TAB_PATHS = ['/dashboard', '/approvals', '/clients', '/notices-dashboard'];

interface Section { key: string; label?: string; items: NavItem[] }

/** The nav items in sidebar order: each group its own section, the rest in runs between them. */
function sections(items: NavItem[]): Section[] {
  const out: Section[] = [];
  const done = new Set<string>();
  let run: NavItem[] = [];
  const flush = () => { if (run.length) out.push({ key: `run-${out.length}`, items: run }); run = []; };
  for (const item of items) {
    const g = NAV_GROUPS.find((x) => x.paths.includes(item.path));
    if (!g) { run.push(item); continue; }
    if (done.has(g.key)) continue;
    done.add(g.key);
    flush();
    out.push({ key: g.key, label: g.label, items: items.filter((i) => g.paths.includes(i.path)).sort((a, b) => g.paths.indexOf(a.path) - g.paths.indexOf(b.path)) });
  }
  flush();
  return out;
}

const icon = (node: React.ReactNode) => (
  <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-primary/10 text-primary [&>svg]:h-[18px] [&>svg]:w-[18px]">{node}</span>
);

const MorePage: React.FC = () => {
  const { user, isStaffRole, logout } = useAuth();
  const navigate = useNavigate();
  const staff = isStaffRole();
  // The tabs' own screens are not repeated here.
  const items = useSidebarNavItems().filter((i) => !staff || !TAB_PATHS.includes(i.path));
  const signOut = async () => { await logout(); navigate('/login'); };

  return (
    <PhonePage title={staff ? 'More' : 'Profile'} subtitle={user ? `${user.firstName} · ${getRoleLabel(user.role)}` : undefined}>
      {!staff && user ? (
        <ListGroup>
          <ListRow leading={icon(<UserRound />)} title={user.firstName} sub={user.userId} chevron={false} />
        </ListGroup>
      ) : null}
      {sections(items).map((s) => (
        <ListGroup key={s.key} label={s.label ?? (staff ? undefined : 'Your screens')}>
          {s.items.map((i) => <ListRow key={i.path} to={i.path} leading={icon(i.icon)} title={i.label} />)}
        </ListGroup>
      ))}
      <section className="flex flex-col gap-1.5">
        <h2 className="px-1 pt-2 text-[13px] font-semibold text-muted-foreground">Face ID / fingerprint</h2>
        <PasskeyManager compact />
        <p className="px-1 text-[13px] text-muted-foreground">Unlocks the screen after 15 minutes idle and confirms sign-offs. Your password always works too.</p>
      </section>
      {staff ? (
        <section className="flex flex-col gap-1.5">
          <h2 className="px-1 pt-2 text-[13px] font-semibold text-muted-foreground">Notify me</h2>
          <PushToggle />
        </section>
      ) : null}
      <ListGroup label="Account">
        <ListRow to="/settings" leading={icon(<Settings />)} title={staff ? 'Settings' : 'Profile and password'} />
        <ListRow onClick={() => void signOut()} leading={icon(<LogOut />)} title={<span className="text-destructive">Sign out</span>} chevron={false} />
      </ListGroup>
    </PhonePage>
  );
};

export default MorePage;
