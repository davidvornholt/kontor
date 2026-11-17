'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInPath } from './auth';
import { serverAuth } from './server';

export const signInWithGitHub = async (): Promise<void> => {
  const { url } = await serverAuth().api.signInSocial({
    body: { provider: 'github', callbackURL: '/' },
    headers: await headers(),
  });
  if (url === undefined) {
    redirect(`${signInPath}?error=github_unavailable`);
  }
  redirect(url);
};

export const signOut = async (): Promise<void> => {
  await serverAuth().api.signOut({ headers: await headers() });
  redirect(signInPath);
};
