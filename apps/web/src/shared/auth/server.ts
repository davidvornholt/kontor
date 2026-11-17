import { webSettings } from '../settings';
import { type Auth, createAuth } from './auth';

let auth: Auth | undefined;

export const serverAuth = (): Auth => {
  auth ??= createAuth(webSettings());
  return auth;
};
