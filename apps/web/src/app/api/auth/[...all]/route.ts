import { handleAuthRequest } from '@/shared/auth/auth';
import { serverAuth } from '@/shared/auth/server';

// Where GitHub sends David back after he signs in.
export const GET = (request: Request): Promise<Response> =>
  handleAuthRequest(serverAuth(), request);
