import { businessEmailAnswer, checkBusinessEmail } from './modules/mail/src/adapters/rer/owner.mjs'
import { demoEffect } from './modules/demo/index.mjs'
import { demoEffectsEnabled } from './modules/demo/effects.mjs'
import { createMailSender, createOwnerRelaySender } from './modules/mail/index.mjs'
import { hashToken } from './modules/operator-auth/crypto.mjs'
import { normalizeEmail } from './modules/operator-auth/policy.mjs'

// MAIL_RECIPIENTS controls sign-in mail and non-Business paging.
// Business paging checks its own exact destination on every handoff. Unset or 'any' keeps ordinary mail; any other value turns mail off.
export function mailRecipients(env) {
 const value = env.MAIL_RECIPIENTS?.trim() || 'any'
 return value === 'any' || value === 'owner' ? value : undefined
}
export function ownerAddress(env) {
 try { return normalizeEmail(env.OWNER_EMAIL) } catch { return undefined }
}
// The last guard before the provider: a message to any other address, or to the
// owner with anyone copied, is refused and the provider is never called.
function toOwner(env, message) {
 const owner = ownerAddress(env)
 const recipients = [...(message.to ?? []), ...(message.cc ?? []), ...(message.bcc ?? [])].map(String)
 return owner && recipients.length === 1 && recipients[0].trim().toLowerCase() === owner
}
function ownerOnly(env, sender) {
 return { ...sender, async send(message) {
  if (!toOwner(env, message)) throw Error('recipient_not_owner')
  return sender.send(message)
 } }
}

function productionMailOptions(env) {
 const provider = env.MAIL_PROVIDER
 const apiKey = env.MAIL_API_KEY || (provider === 'sendgrid' ? env.SENDGRID_API_KEY : provider === 'resend' ? env.RESEND_API_KEY : undefined)
 if (!provider || provider === 'none' || !apiKey || !env.MAIL_FROM) return undefined
 return { provider, mode: 'production', apiKey, ...(provider === 'rer' ? { relayUrl: env.MAIL_RELAY_URL } : {}), ...(provider === 'cloudflare' ? { accountId: env.MAIL_ACCOUNT_ID } : {}) }
}

const senderDigest = (env, options) => hashToken(env.SESSION_SECRET, 'oncall-sign-in-mail', JSON.stringify([env.MAIL_FROM.trim(), options]))

export async function hostedSignInMailSender(env) {
 const options = productionMailOptions(env)
 if (!options || !env.MAIL_FROM.trim()) return undefined
 createMailSender(options)
 return { sender: env.MAIL_FROM.trim(), digest: await senderDigest(env, options) }
}

export function pagingMailMode(env) {
 if (env.RER_DEMO === '1' || demoEffectsEnabled()) return null
 const recipients = mailRecipients(env)
 const options = productionMailOptions(env)
 if (!recipients || !options || !env.MAIL_FROM.trim() || ((recipients === 'owner' || options.provider === 'rer') && !ownerAddress(env))) return null
 try { createMailSender(options) } catch { return null }
 return options.provider === 'rer' ? 'team' : recipients
}

export async function relayAllows(env, to) {
 return pagingMailMode(env) === 'team' && checkBusinessEmail(productionMailOptions(env), to)
}

/** The relay's answer for one mailbox, or null when it gave none. */
export async function relayAnswer(env, to) {
 return pagingMailMode(env) === 'team' && businessEmailAnswer(productionMailOptions(env), to)
}

export function pagingMail(env, fetchPage) {
 const mode = pagingMailMode(env)
 if (!mode) return null
 const options = productionMailOptions(env)
 // The paging gate binds the single destination. Never rewrite it to the owner.
 const sender = createMailSender(options, {fetch: fetchPage})
 return { mode, sender: mode === 'owner' ? ownerOnly(env, sender) : sender }
}

// Keep owner-only authentication on the pinned owner adapter.
const ownerRelay = (options, recipients) => options.provider === 'rer' && recipients === 'owner'

function configuredMail(env, options, recipients, dependencies) {
 const sender = ownerRelay(options, recipients)
  ? createOwnerRelaySender({ ownerEmail: env.OWNER_EMAIL, relayUrl: env.MAIL_RELAY_URL, apiKey: env.MAIL_API_KEY }, dependencies)
  : createMailSender(options, dependencies)
 return sender
}

export function operatorMail(env) {
 const recipients = mailRecipients(env)
 if (!recipients || env.MAIL_PROVIDER === 'none') return undefined
 if (demoEffectsEnabled()) {
  const sender = { send: message => demoEffect(
   () => { throw Error('Mail provider is not configured') },
   () => ({ deliveryId: message.deliveryId, status: 'accepted' }),
  ) }
  return recipients === 'owner' ? ownerOnly(env, sender) : sender
 }
 if (env.AUTH_LOCAL === 'true' && env.MAIL_PROVIDER === 'development') return undefined
 const options = productionMailOptions(env)
 if (!options) return undefined
 const sender = configuredMail(env, options, recipients)
 const signIn = env.AUTH_LOCAL === 'true' ? sender : {async send(message) {
  // Auth uses the token ID as the delivery ID. Stamp it before sending so a
  // pending link keeps the settings that actually sent it.
  await env.DB.prepare("UPDATE oa_tokens SET mail_sender_digest=? WHERE id=? AND kind='magic'")
   .bind(await senderDigest(env, options), message.deliveryId).run()
  return sender.send(message)
 }}
 return recipients === 'owner' ? ownerOnly(env, signIn) : signIn
}
