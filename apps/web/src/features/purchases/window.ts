import { addDays } from '@kontor/archive/dates';
import type { PurchaseWindow } from '@kontor/archive/purchases';
import type { SearchParams } from '@/shared/search-params';

// How far back the purchases page looks, chosen by a link.
export const windows = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: 'A year' },
] as const;

const defaultDays = 90;
export const purchaseLimit = 100;

export const windowDays = (params: SearchParams): number => {
  const days = Number(params.days);
  return windows.some((window) => window.days === days) ? days : defaultDays;
};

export const purchaseWindow = (
  today: string,
  days: number,
): PurchaseWindow => ({
  from: addDays(today, -days),
  to: undefined,
  limit: purchaseLimit,
});
