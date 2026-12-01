// Cookies ignore ports, so every app on one loopback host shares them. The held
// workspace cookie carries this install's port, like Base's native
// operator_session_local_<port>, so a neighbour's cookie neither signs in nor out.
// A hosted (https) install uses a __Host- cookie: a sibling host under a shared
// parent domain cannot set or shadow it.
const legacyName = (url: URL) => `oncall_session_${url.port || (url.protocol === 'https:' ? '443' : '80')}`
const hosted = (url: URL) => url.protocol === 'https:'

export function sessionCookieName(request: Request) {
 const url = new URL(request.url)
 return hosted(url) ? '__Host-oncall_session' : legacyName(url)
}

const values = (request: Request, name: string) =>
 (request.headers.get('cookie') ?? '').split(';').map(v => v.trim()).filter(v => v.startsWith(`${name}=`)).map(v => v.slice(name.length + 1)).filter(Boolean)

// A duplicated name is ambiguous (another host's cookie can share it), so it
// selects no session. On a hosted install the pre-__Host- name is read only when
// no __Host- cookie is present, and is marked legacy: session-token.ts accepts it
// only for a password session issued before the upgrade (see 0174).
export function readSession(request: Request): {token: string; legacy: boolean} | undefined {
 const url = new URL(request.url)
 const current = values(request, sessionCookieName(request))
 if (current.length) return current.length === 1 ? {token: current[0], legacy: false} : undefined
 if (!hosted(url)) return undefined
 const legacy = values(request, legacyName(url))
 return legacy.length === 1 ? {token: legacy[0], legacy: true} : undefined
}

/** The presented token, for signing out and credential hints only; authority uses session-token.ts. */
export const readSessionCookie = (request: Request) => readSession(request)?.token

export const sessionCookieLine = (request: Request, token: string, maxAge: number) =>
 `${sessionCookieName(request)}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`

/** The Set-Cookie line that retires a hosted pre-__Host- cookie, if this install is hosted. */
export function retiredLegacyCookies(request: Request) {
 const url = new URL(request.url)
 return hosted(url) ? [`${legacyName(url)}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0; Secure`] : []
}

/** Every Set-Cookie line that ends this browser's workspace session. */
export const clearedSessionCookies = (request: Request) => [sessionCookieLine(request, '', 0), ...retiredLegacyCookies(request)]
