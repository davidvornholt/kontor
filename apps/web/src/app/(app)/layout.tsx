import { LogOut } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { signOut } from '@/shared/auth/actions';
import { NavLink } from '@/shared/ui/nav-link';

export default function ArchiveLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col px-4 pb-16">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 py-5">
        <Link
          href="/"
          className="casual rounded-sm font-bold text-2xl tracking-tight"
        >
          Kontor
        </Link>
        <nav aria-label="Archive" className="flex flex-1 gap-1 text-sm">
          <NavLink href="/">Overview</NavLink>
          <NavLink href="/bookings">Bookings</NavLink>
          <NavLink href="/purchases">Purchases</NavLink>
        </nav>
        <form action={signOut}>
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-sm px-2 py-1 text-ink-muted text-sm hover:text-ink"
          >
            <LogOut aria-hidden="true" className="size-4" />
            Sign out
          </button>
        </form>
      </header>
      <main className="flex flex-1 flex-col gap-8">{children}</main>
      <footer className="pt-10 text-ink-muted text-xs">
        Read-only. Nothing here can change anything at the bank.
      </footer>
    </div>
  );
}
