import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { pgClientLayer } from '@kontor/db/connections';
import {
  asRole,
  createTestDatabase,
  type TestDatabase,
} from '@kontor/db/testing';
import { Effect } from 'effect';
import type { SqlClient } from 'effect/sql/SqlClient';
import { addDays } from './dates';
import { listAmazonPurchases, listPaypalPurchases } from './purchases';
import {
  seedSyntheticArchive,
  syntheticAmazonOrder,
} from './testing/synthetic-archive';

const today = '2026-11-17';
let database: TestDatabase;

const asReader = <A, E>(effect: Effect.Effect<A, E, SqlClient>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(pgClientLayer(asRole(database.url, 'kontor_reader'))),
    ),
  );

beforeAll(async () => {
  database = await createTestDatabase('kontor_archive_purchases');
  await seedSyntheticArchive(database.url, today);
});

afterAll(async () => {
  await database.drop();
});

describe('Amazon purchases', () => {
  it('groups an order across its charges and refund, with totals in cents', async () => {
    const amazon = await asReader(
      listAmazonPurchases({
        from: addDays(today, -90),
        to: undefined,
        limit: 50,
      }),
    );
    expect(amazon.orders).toEqual([
      {
        orderNumber: syntheticAmazonOrder,
        currency: 'EUR',
        firstBookingDate: addDays(today, -21),
        lastBookingDate: addDays(today, -2),
        count: 3,
        charged: '-37.49',
        refunded: '12.50',
        net: '-24.99',
        bookings: [
          expect.objectContaining({ amount: '-24.99' }),
          expect.objectContaining({ amount: '-12.50' }),
          expect.objectContaining({ amount: '12.50' }),
        ],
      },
    ]);
    expect(amazon.withoutOrder).toEqual([
      expect.objectContaining({
        amount: '-8.99',
        remittance: 'Amazon Prime Mitgliedschaft',
      }),
    ]);
    expect(amazon.moreOrders).toBe(false);
    expect(amazon.moreWithoutOrder).toBe(false);
  });

  it('keeps an order whose refund alone falls in the window, with all its bookings', async () => {
    const amazon = await asReader(
      listAmazonPurchases({
        from: addDays(today, -3),
        to: undefined,
        limit: 50,
      }),
    );
    expect(
      amazon.orders.map((order) => [order.orderNumber, order.count]),
    ).toEqual([[syntheticAmazonOrder, 3]]);
    expect(amazon.withoutOrder).toEqual([]);
  });

  it('says when the period holds more orders or bookings than the limit', async () => {
    const amazon = await asReader(
      listAmazonPurchases({
        from: addDays(today, -90),
        to: undefined,
        limit: 0,
      }),
    );
    expect(amazon).toEqual({
      orders: [],
      moreOrders: true,
      withoutOrder: [],
      moreWithoutOrder: true,
    });
  });

  it('finds nothing before the first booking', async () => {
    const amazon = await asReader(
      listAmazonPurchases({
        from: addDays(today, -400),
        to: addDays(today, -100),
        limit: 50,
      }),
    );
    expect(amazon).toEqual({
      orders: [],
      moreOrders: false,
      withoutOrder: [],
      moreWithoutOrder: false,
    });
  });
});

describe('PayPal purchases', () => {
  it('names the merchant and reference when the remittance carries them', async () => {
    const paypal = await asReader(
      listPaypalPurchases({
        from: addDays(today, -90),
        to: undefined,
        limit: 50,
      }),
    );
    expect(paypal.more).toBe(false);
    expect(
      paypal.bookings.map(({ amount, merchant, reference }) => ({
        amount,
        merchant,
        reference,
      })),
    ).toEqual([
      { amount: '-42.00', merchant: null, reference: '1092837465019' },
      { amount: '-19.99', merchant: 'Musikladen', reference: '1029384756102' },
    ]);
  });

  it('says when the period holds more than the limit', async () => {
    const paypal = await asReader(
      listPaypalPurchases({
        from: addDays(today, -90),
        to: undefined,
        limit: 1,
      }),
    );
    expect(paypal.bookings).toHaveLength(1);
    expect(paypal.more).toBe(true);
  });
});
