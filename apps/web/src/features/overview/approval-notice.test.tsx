import { describe, expect, test } from 'bun:test';
import type { ApprovalReason } from '@kontor/archive/approval';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApprovalNotice } from './approval-notice';

const pausedReasons: readonly ApprovalReason[] = [
  'never-approved',
  'expired',
  'bank-asked',
  'bank-rejected',
  'outcome-unclear',
];

describe('ApprovalNotice', () => {
  test.each(pausedReasons)(
    'a %s pause names the login that starts syncs again',
    (reason) => {
      const markup = renderToStaticMarkup(
        <ApprovalNotice
          status={{
            lastSyncAt: '2026-11-01T06:00:00.000Z',
            approvalExpiresAt: '2026-11-10T06:00:00.000Z',
            daysLeft: 0,
            approvalNeeded: true,
            reason,
            lastSyncOutcome: null,
          }}
        />,
      );
      expect(markup).toContain(
        '<code class="printer">sudo kontor-login</code> on prod-1',
      );
    },
  );

  test('a sync that may continue shows no notice', () => {
    const markup = renderToStaticMarkup(
      <ApprovalNotice
        status={{
          lastSyncAt: '2026-11-01T06:00:00.000Z',
          approvalExpiresAt: '2026-12-01T06:00:00.000Z',
          daysLeft: 14,
          approvalNeeded: false,
          reason: 'bank-still-accepts',
          lastSyncOutcome: null,
        }}
      />,
    );
    expect(markup).toBe('');
  });
});
