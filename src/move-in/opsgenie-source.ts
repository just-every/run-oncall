import { fail } from '../family/response-operations/domain'
import { parseJson } from '../modules/import-kit/src/readers/json'
import { safeValue } from '../modules/import-kit/src/readers/records'
import type { Json, ParsedRecord } from '../modules/import-kit/src/types'

type ResponsePage = {
 data: unknown[]
 totalCount?: number
 paging?: { first?: string; last?: string; next?: string; prev?: string }
 _parent?: { id: string }
 scheduleId?: string
}

/** The attachment API returns 64-bit integers. Keep the decimal identifier,
 * while the upload custodian continues to hold the original JSON bytes. */
export function parseOpsgenieJson(text: string, name: string): Json {
 const location = { artifact: name }
 try { parseJson(text, location) } catch (error) {
  if ((error as {code?: string}).code !== 'MALFORMED_JSON') throw error
  fail('Malformed JSON in the saved export; save a complete JSON response without edits or truncation and preview again. Nothing was imported.')
 }
 const exactID = (key: string, value: unknown, token?: { source?: string }) => {
  if (key !== 'id' || typeof value !== 'number' || Number.isSafeInteger(value)) return value
  if (!token?.source || !/^\d+$/.test(token.source)) fail('An Opsgenie numeric id must be an exact decimal integer. Nothing was imported.')
  return token.source
 }
 return JSON.parse(text, exactID)
}

const isPage = (value: unknown): value is ResponsePage =>
 !!value && typeof value === 'object' && Array.isArray((value as ResponsePage).data)

export function checkOpsgeniePages(bundle: Record<string, Json>) {
 for (const [kind, source] of Object.entries(bundle)) {
  const groups = new Map<string, ResponsePage[]>()
  for (const page of (Array.isArray(source) ? source : [source])) {
   if (!isPage(page)) {
    if (page && typeof page === 'object' && (Object.hasOwn(page, 'paging') || Object.hasOwn(page, 'totalCount')))
     fail(`Opsgenie ${kind} contains pagination without a data list. Nothing was imported.`)
    continue
   }
   const parent = page._parent?.id ?? page.scheduleId ?? ''
   const pages = groups.get(parent) ?? []
   pages.push(page)
   groups.set(parent, pages)
  }
  for (const pages of groups.values()) {
   if (!pages.some(page => page.paging !== undefined || page.totalCount !== undefined)) continue
   const refuse = (why: string): never => fail(`Incomplete Opsgenie ${kind} export. ${why} Save all response pages for the same query and preview again. Nothing was imported.`)
   const records = pages.reduce((count, page) => count + page.data.length, 0)
   const links = new Set<string>()
   const link = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined
   for (const [index, page] of pages.entries()) {
    if (page.totalCount !== undefined && page.totalCount !== records) refuse(`The saved total is ${Number.isSafeInteger(page.totalCount) ? page.totalCount : 'invalid'} but the file contains ${records} rows.`)
    const paging = page.paging
    if (paging !== undefined && (!paging || typeof paging !== 'object' || Array.isArray(paging))) refuse('The paging metadata is invalid.')
    for (const value of [paging?.first, paging?.last, paging?.prev, paging?.next])
     if (value != null && !link(value)) refuse('A pagination link is invalid.')
    if (!index && paging?.prev) refuse('The first supplied page refers to a previous page.')
    const next = link(paging?.next)
    if (!!next !== (index < pages.length - 1))
     refuse(next ? 'The last supplied page has a continuation.' : 'An intermediate page has no continuation.')
    if (next !== undefined) {
     if (links.has(next) || next === paging?.first) refuse('A continuation points back to a page already supplied.')
     if (paging?.last && next === paging.last && index < pages.length - 2)
      refuse('The continuation and the last-page link disagree.')
     links.add(next)
    }
   }
  }
 }
}

/** A saved child response needs the parent from its request URL when the
 * provider does not echo it in the JSON. These IDs are scoped at source. */
export function opsgenieChildId(kind: string, payload: any, fallback: string, pointer: string): string {
 if (kind === 'overrides') {
  const parent = payload?.scheduleId ?? payload?.schedule_id ?? payload?._parent?.id
  return parent === undefined ? fallback : JSON.stringify([parent, fallback])
 }
 if (!['alert_attachments', 'incident_notes', 'incident_logs'].includes(kind)) return fallback
 const parent = payload?._parent?.id
 const field = kind === 'alert_attachments' ? 'id' : 'offset'
 const id = payload?.[field]
 if (typeof parent !== 'string' || !parent.trim() || !['string', 'number'].includes(typeof id) || String(id).trim() === '')
  fail(`Opsgenie ${kind} at ${pointer} needs the parent id from its request URL and its original ${field}. Nothing was imported.`)
 return JSON.stringify([parent, String(id)])
}

export function checkOpsgenieOriginal(value: Json, name: string) {
 // The shared raw reader checks each record. Check the entire document too,
 // including response metadata that only remains in the original artifact.
 safeValue(value, [], { artifact: name })
}

export function validateOpsgenieIdentities(records: ParsedRecord[]) {
 const seen = new Map<string, ParsedRecord>()
 for (const record of records) {
  const identity = JSON.stringify([record.kind, record.sourceId]), prior = seen.get(identity)
  if (prior && JSON.stringify(prior.payload) !== JSON.stringify(record.payload)) {
   // Base also compares canonical content, so compare records independently
   // of the ordering in which identical JSON object keys were serialized.
   if (safeValue(prior.payload) !== safeValue(record.payload))
    fail(`Conflicting Opsgenie ${record.kind} source id "${record.sourceId}" at ${prior.pointer} and ${record.pointer}. Keep one current response per object. Nothing was imported.`)
  }
  seen.set(identity, record)
 }
}
