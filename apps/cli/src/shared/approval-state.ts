import { approvalStatus, readApprovalFacts } from '@kontor/archive/approval';
import { Clock, Effect } from 'effect';
import { Settings } from './settings';

// The approval status with the validity this deployment counts.
export const currentApprovalStatus = Effect.fn('currentApprovalStatus')(
  function* () {
    const settings = yield* Settings;
    const facts = yield* readApprovalFacts();
    const now = yield* Clock.currentTimeMillis;
    return approvalStatus(facts, now, settings.approvalValidityDays);
  },
);
