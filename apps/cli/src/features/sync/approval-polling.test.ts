import { describe, expect, it } from 'bun:test';
import { Duration, Effect } from 'effect';
import { waitForApproval } from './approval-polling';
import type { BankSession, Reply } from './bank-session';

// Only the TAN method's timing is read, and none is set.
const session = {
  selectedTanMethod: () => undefined,
} as unknown as BankSession;

const options = {
  say: () => Effect.void,
  minPollInterval: Duration.zero,
  approvalTimeout: Duration.seconds(10),
};

const pending = (reference: string | undefined): Reply<string> => ({
  _tag: 'ApprovalRequested',
  reference,
  answers: [{ code: 3956, text: 'Sicherheitsfreigabe steht noch aus.' }],
});

const done: Reply<string> = { _tag: 'Done', value: 'approved', answers: [] };

// Polls with the replies in turn and records which reference each used.
const pollWith = (replies: ReadonlyArray<Reply<string>>) => {
  const polled: Array<string> = [];
  const poll = (reference: string) => {
    polled.push(reference);
    return Effect.succeed(replies[polled.length - 1] ?? done);
  };
  return { polled, poll };
};

describe('waiting for an approval', () => {
  it('keeps polling the same approval when a pending reply names none', async () => {
    const { polled, poll } = pollWith([pending(undefined), done]);
    const result = await Effect.runPromise(
      waitForApproval(session, options)(pending('A'), poll),
    );
    expect(result).toEqual(done);
    expect(polled).toEqual(['A', 'A']);
  });

  it('polls a new approval the bank asks for', async () => {
    const { polled, poll } = pollWith([pending('B'), pending('B'), done]);
    const result = await Effect.runPromise(
      waitForApproval(session, options)(pending('A'), poll),
    );
    expect(result).toEqual(done);
    expect(polled).toEqual(['A', 'B', 'B']);
  });
});
