import type { MailSender } from './modules/operator-auth/index.mjs'
import type { Bindings } from './auth.server'
export function operatorMail(env: Bindings): MailSender | undefined
export function hostedSignInMailSender(env: Bindings): Promise<{sender: string; digest: string} | undefined>
export function mailRecipients(env: Bindings): 'any' | 'owner' | undefined
export function ownerAddress(env: Bindings): string | undefined
export function pagingMailMode(env: Bindings): 'any' | 'owner' | 'team' | null
export function pagingMail(env: Bindings, fetchPage?: typeof fetch): {mode: 'any' | 'owner' | 'team'; sender: MailSender} | null
export function relayAllows(env: Bindings, to: string): Promise<boolean>
export function relayAnswer(env: Bindings, to: string): Promise<boolean | null>
