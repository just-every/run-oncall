import { checkedInstallationName, installationNameRead, resolvedInstallationName, savedInstallationName, type InstallationDocumentRead, type InstallationNameRow } from './brand/installation';
import { businessSettings } from './agent-door/business';
import { auditIdentity } from './audit-store'
import { createOwnerClaimHandler } from './modules/owner-claim/index.mjs'
import { businessOpenProof } from './modules/owner-claim/business-open.mjs'
import { IMPORT_DOOR_KEY } from './move-in/door-key'
import { RestoreMappingRefused } from './identity-link'
import { finishClaimedWorkspace } from './first-run/claim'
import { firstRunResponse } from './base/setup'
import { admitted } from './base/setup-state'
import { brandDocumentResponse } from './brand/document-response'
import { returnPath, withReturn } from './app/return-path'
import { createOperatorAuth, createAuthHandler, createSignInHandler, devGate, devNotFound, isLoopbackHost, normalizeEmail, safeReturnTo, type AuthConfig } from './modules/operator-auth/index.mjs'
import { mailRecipients, operatorMail, ownerAddress } from './mail.server.mjs'
import branding from './branding.json'
import { clearedSessionCookies } from './session-cookie'
import { boundedRequest } from './request-body'
import { importSettingsResponse, importSettingsRow, readImportSettings } from './move-in/door-settings'
import type { OwnerClaimConfig } from './modules/owner-claim/index.mjs'
import { rejectedResponse } from './base/rejected-response'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: '/rer-theme.css', productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 WORKSPACE: DurableObjectNamespace<import('./workspace-object').OncallWorkspace>
 RER_IMPORT_DOOR?: string
 RER_BUSINESS_TRUST?: string
 RER_DEMO?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 INBOUND_EMAIL_DOMAIN?: string
 DB: D1Database
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 PAGERDUTY_OAUTH_CLIENT_ID?: string
 PAGERDUTY_OAUTH_CLIENT_SECRET?: string
 SESSION_SECRET: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'none' | 'development' | 'rer' | 'resend' | 'sendgrid' | 'cloudflare'
 /** 'owner': allow sign-in mail and non-Business pages only for the installation owner's address. */
 MAIL_RECIPIENTS?: string
 MAIL_RELAY_URL?: string
 MAIL_FROM?: string
 MAIL_API_KEY?: string
 MAIL_ACCOUNT_ID?: string
 SENDGRID_API_KEY?: string
 RESEND_API_KEY?: string
 TEXT_RELAY_URL?: string
 /** Hosted deploys: built files and the deploy identity the deploy kit binds. */
 ASSETS?: Fetcher
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
}

export const runtimeBindings = (env: Bindings): Bindings => env.RER_DEV_ORIGIN && env.AUTH_LOCAL === 'true' ? { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN } : env
export const authConfig = (env: Bindings): AuthConfig => ({ origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_PROVIDER === 'none' ? undefined : env.MAIL_FROM ?? (env.RER_DEMO === '1' ? 'oncall@northline.example' : undefined), branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
// With MAIL_RECIPIENTS=owner a sign-in link is minted only for the active owner
// account at OWNER_EMAIL. Any other address gets no token and no mail, and the
// same public answer as an unknown address. Nobody else is asked for a proof by mail.
const signInMail = (env: Bindings) => mailRecipients(env) === 'owner'
 ? { mailReaches: ({ email }: { email: string }) => email === ownerAddress(env),
  beforeMagicLink: ({ email, operator }: { email: string; operator: { role: string; status: string; email: string } }) =>
  Boolean(ownerAddress(env)) && email === ownerAddress(env) && operator.email === email && operator.role === 'owner' && operator.status === 'active' }
 : {}
export function operatorAuth(env: Bindings, waitUntil?: (promise: Promise<unknown>) => void) {
 const trust = ownerClaimConfig(env)
 return createOperatorAuth({ db: env.DB, config: authConfig(env), mailProofDeployment: env, waitUntil, mailSender: operatorMail(env), hooks: signInMail(env),
  // An owner who opens Oncall from the Business shows with its signature that it is them.
  ...(trust ? { businessOpenProof: businessOpenProof({ db: env.DB, trust, doorKey: IMPORT_DOOR_KEY }) } : {}),
  clientIp: request => request.headers.get('CF-Connecting-IP') ?? '' })
}

export function ownerClaimConfig(env:Bindings):OwnerClaimConfig|null {
 if(!env.RER_OWNER_CLAIM_PUBLIC_KEYS)return null
 return {issuer:env.RER_OWNER_CLAIM_ISSUER??'',installationId:env.RER_OWNER_CLAIM_INSTALLATION_ID??'',
  appOrigin:env.AUTH_ORIGIN,expectedEmail:env.OWNER_EMAIL,publicKeys:JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS)}
}

export function clearWorkspaceSession(response: Response, request: Request): Response {
 const headers = new Headers(response.headers)
 for (const line of clearedSessionCookies(request)) headers.append('set-cookie', line)
 return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' }
async function finishProvisioning(env: Bindings, response: Response) {
 try {
  await finishClaimedWorkspace(env, true)
  return response
 } catch (error) {
  if (error instanceof RestoreMappingRefused)
   return Response.json({error:'restore_administrator_unavailable'}, {status:error.status, headers:privateHeaders})
  throw error
 }
}
export async function authResponse(request: Request, original: Bindings, document: InstallationDocumentRead, waitUntil: (promise: Promise<unknown>) => void): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 // The signed claim exists only on its own route, and only while the platform still holds SETUP_TOKEN. The trust stays bound after the
 // claim (the import and agent doors read it), but the platform then retires the token: every other route must not build the handler.
 const claim=ownerClaimConfig(env)
 if (claim && url.pathname === '/auth/owner-claim') {
  if (!env.SETUP_TOKEN) return Response.json({ error: 'claim_unavailable' }, { status: 409, headers: privateHeaders })
  const signed = await createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env),
   clientIp: req => req.headers.get('CF-Connecting-IP') ?? '', ...claim })(request)
  // With SETUP_TOKEN present, the signed handler checks origin and signature
  // before returning claim_unavailable for an initialized database. Recover a
  // previously committed signed claim without issuing another owner session.
  if (signed?.status === 303 || signed?.status === 409 &&
    (await signed.clone().json<{error:string}>()).error === 'claim_unavailable' &&
    await env.DB.prepare('SELECT 1 FROM oc_owner_claims WHERE singleton=1 AND completed=1 AND installation_id=? AND email=?')
      .bind(claim.installationId, env.OWNER_EMAIL.trim().toLowerCase()).first()) {
   return finishProvisioning(env, signed)
  }
  if (signed) return signed
 }
 if (url.pathname === '/signin' || url.pathname === '/signin/local') {
  if (!admitted(request, env.AUTH_ORIGIN)) return new Response('Not found', { status: 404, headers: privateHeaders })
 }
 // Keep rer's private local owner-entry key exchange independent of mail.
 if (url.pathname === '/__dev/key') {
  const gate = devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' })
  return await gate?.exchange(request) ?? devNotFound()
 }
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  if (request.method === 'GET' && await operatorAuth(env).getSession(request)) {
   return new Response(null,{status:303,headers:{...privateHeaders,location:safeReturnTo(url.searchParams.get('returnTo'))}})
  }
  const page = await createSignInHandler(operatorAuth(env), {
   defaultReturnTo: '/app',
   links: async () => {
    const read = await installationNameRead(env.DB, ', EXISTS(SELECT 1 FROM credentials) AS hasPassword')
      .first<InstallationNameRow & {hasPassword: number}>();
    if (!read) throw new Error('Sign-in document state unavailable');
    document.branding = read;
    return [
     ...(isLoopbackHost(url.hostname) ? [{ href: '/docs/install#sign-in-emails-on-your-computer', label: 'Local owner entry and sign-in email settings' }] : []),
     // Workspace members use installation-local credentials on local and hosted apps.
     ...(read.hasPassword ? [{ href: withReturn('/signin/local', returnPath(url.searchParams.get('returnTo'))), label: 'Sign in with a workspace password' }] : []),
    ];
   },
  })(request)
  if (page) {
   let hint = ''
   try { hint = normalizeEmail(url.searchParams.get('login_hint')) } catch { /* Invalid hints leave the field empty. */ }
   let document = hint && request.method === 'GET'
    ? new HTMLRewriter().on('#signin-email', { element(input) { input.setAttribute('value', hint) } }).transform(page)
    : page
   if (env.MAIL_PROVIDER === 'none') document = new HTMLRewriter().on('.notice', { element(notice) {
    if (!url.searchParams.has('notice')) notice.setInnerContent('Email is off for this installation. Email sign-in links and invitations are unavailable.')
    notice.after('<p>The installation owner can run <code>rer signin</code> from the checkout that deployed it, using the same Cloudflare credentials and recorded deployment.</p>', { html: true })
   } }).transform(document)
   return brandDocumentResponse(document)
  }
 }
 if (url.pathname.startsWith('/auth/')) {
  const actor=await operatorAuth(env).getSession(request)
  if(actor) {
   const mapped=await env.DB.prepare('SELECT member_id FROM operator_members WHERE operator_id=?').bind(actor.operator.id).first<{member_id:string}>()
   auditIdentity(env.DB,{actor:{kind:'member',id:mapped?.member_id??actor.operator.id}})
  }
  // Invitations cannot promise email delivery while the installation has mail off
  // or mails its owner only. Preserve the native authentication/authority refusal for other callers.
  if ((env.MAIL_PROVIDER === 'none' || mailRecipients(env) !== 'any') && url.pathname === '/auth/invite' && request.method === 'POST'
   && actor && ['owner', 'admin'].includes(actor.operator.role) && request.headers.get('origin') === env.AUTH_ORIGIN && request.headers.get('sec-fetch-site') !== 'cross-site') {
   return Response.json({ error: 'mail_unavailable' }, { status: 503, headers: privateHeaders })
  }
  const settings=await importSettingsResponse(request,env)
  if(settings)return rejectedResponse(request,settings)
  let auth = operatorAuth(env, waitUntil)
  if (['/auth/confirm', '/auth/owner-signin'].includes(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
   const read = await installationNameRead(env.DB).first<InstallationNameRow>()
   if (!read) throw new Error('Installation name unavailable')
   document.branding = read
   auth = { ...auth, presentation: { ...auth.presentation, productName: resolvedInstallationName(read) } }
  }
  let response = await createAuthHandler(auth)(request)
  if (url.pathname === '/auth/bootstrap' && (response?.status === 303 ||
    response?.status === 409 && (await response.clone().json<{error:string}>()).error === 'already_initialized')) {
   response = await finishProvisioning(env, response)
  }
  if(url.pathname==='/auth/settings/identity'&&request.method==='GET'&&response?.ok&&response.headers.get('content-type')?.includes('text/html')) {
   const row=importSettingsRow(await readImportSettings(env))
   response=new HTMLRewriter().on('.secondary-link',{element(element){element.before(row,{html:true})}}).transform(response)
  }
  // Only an explicit, successful new sign-in replaces the held workspace
  // cookie. Ordinary requests must still reject rotated/revoked sessions.
  // Email and private owner-link confirmation issue a new native session.
  // Retire a restore cookie bound to the previous native session on either door.
  if (['/auth/confirm', '/auth/owner-signin'].includes(url.pathname) && request.method === 'POST' && response?.status === 303 && response.headers.has('set-cookie')) {
   response = clearWorkspaceSession(response, request)
  }
  return brandDocumentResponse(response)
 }
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  let installation: string | null = null
  if (url.pathname === '/setup' && request.method === 'POST') {
   // The first-run form is a few short fields; bound it before any parse or check.
   const bounded = await boundedRequest(request, 16384)
   if (bounded instanceof Response) return bounded
   request = bounded
  }
  if (url.pathname === '/setup' && request.method === 'POST' && request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
   const form = await request.clone().formData()
   if (form.has('installationName')) {
    installation = checkedInstallationName(form.get('installationName'))
    if (!installation) return Response.json({error: 'Enter an installation name of 1 to 80 characters.'}, {status: 400, headers: privateHeaders})
   }
  }
  const auth = operatorAuth(env)
  const setup = await firstRunResponse(request, env, auth, { theme })
  if (setup) {
   if (installation && setup.status === 303 && setup.headers.get('location') === '/app' && installation !== await savedInstallationName(env)) {
    const session = await auth.getSession(request)
    if (session?.operator.role === 'owner') await businessSettings(env).setOverride('display_name', installation, session.operator.id)
   }
   if (url.pathname === '/setup' && ['GET','HEAD'].includes(request.method) && setup.ok) {
    // A held claim made by an earlier edition can still have an unfinished
    // first-run record. Base has authenticated the owner and admitted the host.
    const session = await auth.getSession(request)
    if (session?.operator.role === 'owner' && session.operator.email === env.OWNER_EMAIL.trim().toLowerCase()) {
     await finishClaimedWorkspace(env)
     return new Response(null,{status:303,headers:{...privateHeaders,location:'/app'}})
    }
   }
   return brandDocumentResponse(setup)
  }
 }
 if (url.pathname === '/app') return new Response(null,{status:303,headers:{location:'/'}})
 return null
}
