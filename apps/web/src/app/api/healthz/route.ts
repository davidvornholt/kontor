import { connection } from 'next/server';
import { webSettings } from '@/shared/settings';

// Answers the container's health check without touching the archive. Without
// complete settings nobody can sign in, so it fails and the log says why.
export const GET = async (): Promise<Response> => {
  await connection();
  webSettings();
  return new Response('ok', {
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
  });
};
