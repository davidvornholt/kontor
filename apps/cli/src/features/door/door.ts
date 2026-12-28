import { Result } from 'effect';

// The agent door: the restricted SSH key's forced command hands Kontor the
// command line the agent asked for, and Kontor runs it only if it is one of
// the read commands. No shell ever sees the line; Kontor splits it itself.

// The commands the read-only agent door serves. Everything else, sync, login
// and payments above all, stays with the user at a terminal, the timer on
// the server, and the payment door.
export const doorCommands = [
  'status',
  'accounts',
  'balances',
  'transactions',
  'totals',
  'help',
] as const;

// Longer lines are not something an agent needs.
const maxLength = 2000;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what the door refuses.
const controlCharacter = /[\u0000-\u001f\u007f]/u;

type Quote = '"' | "'";

type Splitting = {
  readonly words: ReadonlyArray<string>;
  readonly word: string | undefined;
  readonly quote: Quote | undefined;
};

const extend = (state: Splitting, character: string): Splitting => ({
  ...state,
  word: `${state.word ?? ''}${character}`,
});

const step = (state: Splitting, character: string): Splitting => {
  if (state.quote !== undefined) {
    return character === state.quote
      ? { ...state, quote: undefined }
      : extend(state, character);
  }
  if (character === '"' || character === "'") {
    return { ...state, quote: character, word: state.word ?? '' };
  }
  if (character !== ' ') {
    return extend(state, character);
  }
  return state.word === undefined
    ? state
    : { ...state, words: [...state.words, state.word], word: undefined };
};

// Splits a command line into words: spaces separate them, and single or
// double quotes keep spaces in one word. Quotes do not nest and there are no
// escapes. Control characters, tabs included, are refused.
export const tokenize = (
  line: string,
): Result.Result<ReadonlyArray<string>, string> => {
  if (line.length > maxLength) {
    return Result.fail(`the command is longer than ${maxLength} characters`);
  }
  if (controlCharacter.test(line)) {
    return Result.fail('the command contains control characters');
  }
  const end = Array.from(line).reduce(step, {
    words: [],
    word: undefined,
    quote: undefined,
  });
  if (end.quote !== undefined) {
    return Result.fail(`the command has an unclosed ${end.quote} quote`);
  }
  return Result.succeed(
    end.word === undefined ? end.words : [...end.words, end.word],
  );
};

// The commands the payment door serves: proposing, showing, approving and
// cancelling payments, and nothing that reads the archive.
export const paymentDoorCommands = [
  'propose-payment',
  'payments',
  'approve-payment',
  'cancel-payment',
  'help',
] as const;

// The arguments to run for an agent's command line, which may start with
// the program name, if the door serves its command.
export const doorArguments = (
  line: string,
  served: ReadonlyArray<string> = doorCommands,
): Result.Result<ReadonlyArray<string>, string> =>
  Result.flatMap(tokenize(line), (words) => {
    const args = words[0] === 'kontor' ? words.slice(1) : words;
    const [command] = args;
    if (command === undefined || command === '--help' || command === '-h') {
      return Result.succeed(['help']);
    }
    return served.includes(command)
      ? Result.succeed(args)
      : Result.fail(
          `"${command}" is not available through this door; it serves: ${served.join(', ')}`,
        );
  });
