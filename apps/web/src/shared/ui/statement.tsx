import type { ReactNode } from 'react';

// A strip of statement paper with its torn-off top edge.
export const Statement = ({
  title,
  aside,
  children,
}: {
  readonly title: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) => (
  <section className="torn-edge bg-paper px-4 pt-6 pb-4 shadow-[0_1px_2px_oklch(0.3_0.04_255/0.15)] sm:px-6">
    <div className="border-rule flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-b border-dashed pb-3">
      <h2 className="casual text-lg font-semibold">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export const EmptyLine = ({ children }: { readonly children: ReactNode }) => (
  <p className="text-ink-muted py-6 text-center text-sm">{children}</p>
);
