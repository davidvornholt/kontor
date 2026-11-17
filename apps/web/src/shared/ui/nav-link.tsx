'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

export const NavLink = ({
  href,
  children,
}: {
  readonly href: string;
  readonly children: ReactNode;
}) => {
  const current = usePathname() === href;
  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className="rounded-sm px-2 py-1 text-ink-muted underline-offset-6 hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:decoration-stamp"
    >
      {children}
    </Link>
  );
};
