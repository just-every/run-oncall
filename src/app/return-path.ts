import {safeReturnTo} from '../modules/operator-auth/policy.mjs';
import {isWorkspacePath} from './paths';

/** The app address someone asked for before signing in; null for the front page or anything that is not an app page. */
export function returnPath(value: unknown): string | null {
  const path = safeReturnTo(value, '/');
  const {pathname} = new URL(path, 'http://app.invalid');
  return pathname !== '/' && isWorkspacePath(pathname) ? path : null;
}

/** Carry that address along to the next sign-in step. */
export function withReturn(href: string, path: string | null) {
  return path ? `${href}${href.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(path)}` : href;
}
