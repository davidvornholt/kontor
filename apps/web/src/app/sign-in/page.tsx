import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
// biome-ignore lint/correctness/noUnresolvedImports: Biome's resolver misses React's Suspense, which @types/react declares as a namespace constant.
import { Suspense } from 'react';
import { signInWithGitHub } from '@/shared/auth/actions';
import { sessionFor } from '@/shared/auth/session';

export const metadata: Metadata = { title: 'Sign in' };

type SignInParams = Readonly<
  Record<string, string | ReadonlyArray<string> | undefined>
>;

const GitHubMark = () => (
  <svg aria-hidden="true" viewBox="0 0 16 16" className="size-5 fill-current">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

// Why the last attempt failed, from the error Better Auth or the sign-in
// action put in the address.
const problemFor = (error: string | undefined): string | null => {
  if (error === undefined) {
    return null;
  }
  if (error === 'account_not_allowed' || error === 'ACCOUNT_NOT_ALLOWED') {
    return 'That GitHub account may not use Kontor. Sign in with the account Kontor was set up for.';
  }
  if (error === 'access_denied') {
    return 'GitHub sign-in was cancelled.';
  }
  return 'GitHub sign-in did not finish. Try again.';
};

const SignIn = async ({
  searchParams,
}: {
  readonly searchParams: Promise<SignInParams>;
}) => {
  if ((await sessionFor(await headers())) !== null) {
    redirect('/');
  }
  const { error } = await searchParams;
  const problem = problemFor(typeof error === 'string' ? error : undefined);
  return (
    <>
      {problem === null ? null : (
        <p
          role="alert"
          className="rounded-sm border-2 border-alert px-3 py-2 text-sm"
        >
          {problem}
        </p>
      )}
      <form action={signInWithGitHub}>
        <button
          type="submit"
          className="flex w-full items-center justify-center gap-2 rounded-sm bg-ink px-4 py-2.5 font-medium text-paper hover:bg-ink/85"
        >
          <GitHubMark />
          Sign in with GitHub
        </button>
      </form>
    </>
  );
};

export default function SignInPage({
  searchParams,
}: {
  readonly searchParams: Promise<SignInParams>;
}) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4">
      <div className="torn-edge flex flex-col gap-5 bg-paper px-6 pt-9 pb-7 shadow-[0_1px_2px_oklch(0.3_0.04_255/0.15)]">
        <div className="flex flex-col gap-1">
          <h1 className="casual font-bold text-3xl tracking-tight">Kontor</h1>
          <p className="text-ink-muted text-sm">
            The bank archive, to read. Only its owner can sign in.
          </p>
        </div>
        <Suspense fallback={null}>
          <SignIn searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
