import type { Metadata } from 'next';
// biome-ignore lint/correctness/noUnresolvedImports: Biome's resolver misses React's Suspense, which @types/react declares as a namespace constant.
import { Suspense } from 'react';
import { BookingResults } from '@/features/bookings/booking-results';
import type { SearchParams } from '@/features/bookings/search';
import { Reading } from '@/shared/ui/reading';

export const metadata: Metadata = { title: 'Bookings' };

export default function BookingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  return (
    <>
      <h1 className="casual font-bold text-3xl tracking-tight">Bookings</h1>
      <Suspense fallback={<Reading />}>
        <BookingResults searchParams={searchParams} />
      </Suspense>
    </>
  );
}
