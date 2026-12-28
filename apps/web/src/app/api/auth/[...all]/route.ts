import { handleAuthRequest } from '@/shared/auth/auth';
import { serverAuth } from '@/shared/auth/server';

// Where GitHub sends the user back after they sign in.
export const GET = (request: Request): Promise<Response> =>
  handleAuthRequest(serverAuth(), request);
