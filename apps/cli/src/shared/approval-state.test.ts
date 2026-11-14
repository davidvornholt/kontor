import { describe, expect, it } from 'bun:test';
import { type ApprovalFacts, approvalStatus } from './approval-state';

const day = 24 * 60 * 60 * 1000;
const approvedAt = '2026-10-01T08:00:00.000Z';
const approved = Date.parse(approvedAt);

const facts = (overrides: Partial<ApprovalFacts> = {}): ApprovalFacts => ({
  lastSyncAt: undefined,
  lastApprovedAt: approvedAt,
  lastClearedAt: approvedAt,
  lastBlock: undefined,
  lastSyncOutcome: undefined,
  ...overrides,
});

describe('approval status', () => {
  it('needs a login before the first approval', () => {
    expect(
      approvalStatus(
        facts({ lastApprovedAt: undefined, lastClearedAt: undefined }),
        approved,
        90,
      ),
    ).toEqual({
      lastSyncAt: null,
      approvalExpiresAt: null,
      daysLeft: 0,
      approvalNeeded: true,
      reason: 'never-approved',
      lastSyncOutcome: null,
    });
  });

  it('counts down the days from the last approval', () => {
    const status = approvalStatus(facts(), approved + 10 * day, 90);
    expect(status).toMatchObject({
      approvalExpiresAt: '2026-12-30T08:00:00.000Z',
      daysLeft: 80,
      approvalNeeded: false,
      reason: 'valid',
    });
    expect(approvalStatus(facts(), approved + 89.5 * day, 90).daysLeft).toBe(1);
  });

  it('expires after the configured validity', () => {
    expect(approvalStatus(facts(), approved + 90 * day, 90)).toMatchObject({
      daysLeft: 0,
      approvalNeeded: true,
      reason: 'expired',
    });
    expect(approvalStatus(facts(), approved + 90 * day, 180)).toMatchObject({
      daysLeft: 90,
      approvalNeeded: false,
    });
  });

  it('blocks when the bank asked or refused after the last approval', () => {
    const asked = facts({
      lastBlock: { kind: 'sca_requested', at: '2026-10-05T03:00:00.000Z' },
    });
    expect(approvalStatus(asked, approved + 5 * day, 90)).toMatchObject({
      approvalNeeded: true,
      reason: 'bank-asked',
      daysLeft: 0,
    });
    const refused = facts({
      lastBlock: { kind: 'bank_rejected', at: '2026-10-05T03:00:00.000Z' },
    });
    expect(approvalStatus(refused, approved + 5 * day, 90).reason).toBe(
      'bank-rejected',
    );
    const sameMoment = facts({
      lastBlock: { kind: 'bank_rejected', at: approvedAt },
    });
    expect(approvalStatus(sameMoment, approved + 5 * day, 90).reason).toBe(
      'bank-rejected',
    );
    const unclear = facts({
      lastBlock: { kind: 'outcome_unclear', at: '2026-10-05T03:00:00.000Z' },
    });
    expect(approvalStatus(unclear, approved + 5 * day, 90)).toMatchObject({
      approvalNeeded: true,
      reason: 'outcome-unclear',
    });
  });

  it('remembers a refusal from before the first approval', () => {
    const refused = facts({
      lastApprovedAt: undefined,
      lastClearedAt: undefined,
      lastBlock: { kind: 'bank_rejected', at: approvedAt },
    });
    expect(approvalStatus(refused, approved, 90).reason).toBe('bank-rejected');
    const asked = facts({
      lastApprovedAt: undefined,
      lastClearedAt: undefined,
      lastBlock: { kind: 'sca_requested', at: approvedAt },
    });
    expect(approvalStatus(asked, approved, 90).reason).toBe('never-approved');
  });

  it('lifts a block with the next approval', () => {
    const later = '2026-10-06T09:00:00.000Z';
    const status = approvalStatus(
      facts({
        lastApprovedAt: later,
        lastClearedAt: later,
        lastBlock: { kind: 'bank_rejected', at: '2026-10-05T03:00:00.000Z' },
      }),
      Date.parse(later) + day,
      90,
    );
    expect(status).toMatchObject({ approvalNeeded: false, reason: 'valid' });
  });

  it('keeps syncing when a login after expiry found the bank still accepts', () => {
    const confirmedAt = new Date(approved + 91 * day).toISOString();
    const status = approvalStatus(
      facts({ lastClearedAt: confirmedAt }),
      approved + 92 * day,
      90,
    );
    expect(status).toMatchObject({
      approvalNeeded: false,
      reason: 'bank-still-accepts',
      daysLeft: 0,
    });
  });
});
