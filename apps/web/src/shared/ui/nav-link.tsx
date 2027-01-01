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
      className="text-ink-muted hover:text-ink aria-[current=page]:text-ink aria-[current=page]:decoration-stamp rounded-sm px-2 py-1 underline-offset-6 aria-[current=page]:font-semibold aria-[current=page]:underline aria-[current=page]:decoration-2"
    >
      {children}
    </Link>
  );
};
