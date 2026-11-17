// Answers the container's health check without touching the archive.
export const GET = (): Response =>
  new Response('ok', {
    headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
  });
