import {changeHash} from './changes/credentials';
import {readSession} from './session-cookie';

/** The digest of the browser's workspace session cookie, or undefined when it may not authenticate.
 * A hosted pre-__Host- cookie authenticates only a password session that existed before the upgrade
 * (it expires by the cutover 0174 recorded); otherwise it is ignored, so a parent-domain cookie
 * planted by a sibling host can never select a session. */
export async function sessionCookieDigest(db: D1Database, request: Request): Promise<string | undefined> {
  const cookie = readSession(request);
  if (!cookie) return undefined;
  const digest = await changeHash(cookie.token);
  if (!cookie.legacy) return digest;
  // Live as well: an expired pre-upgrade token must fall through to the native session, not block it.
  const held = await db.prepare(`SELECT 1 FROM sessions WHERE token=? AND operator_session IS NULL AND expires>?
    AND expires<=(SELECT legacy_until FROM oc_session_cookie_cutover WHERE id=1)`).bind(digest, Date.now()).first();
  return held ? digest : undefined;
}
