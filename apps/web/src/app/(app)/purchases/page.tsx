import type { Metadata } from 'next';
// biome-ignore lint/correctness/noUnresolvedImports: Biome's resolver misses React's Suspense, which @types/react declares as a namespace constant.
import { Suspense } from 'react';
import type { SearchParams } from '@/features/bookings/search';
import { Purchases } from '@/features/purchases/purchases';
import { Reading } from '@/shared/ui/reading';

export const metadata: Metadata = { title: 'Purchases' };

export default function PurchasesPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="casual font-bold text-3xl tracking-tight">Purchases</h1>
        <p className="text-ink-muted text-sm">
          Amazon and PayPal bookings, with what to search your mail for to find
          what they paid for.
        </p>
      </div>
      <Suspense fallback={<Reading />}>
        <Purchases searchParams={searchParams} />
      </Suspense>
    </>
  );
}
