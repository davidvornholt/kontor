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
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 border-rule border-b border-dashed pb-3">
      <h2 className="casual font-semibold text-lg">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

export const EmptyLine = ({ children }: { readonly children: ReactNode }) => (
  <p className="py-6 text-center text-ink-muted text-sm">{children}</p>
);
