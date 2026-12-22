import type { JsonSchema, ToolDefinition } from '../modules/agent-door/index.ts'
import { validateSchema } from '../modules/agent-door/json-schema.ts'

type Shape = Exclude<JsonSchema, boolean> & Record<string, any>
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function wanted(schema: Shape): string {
  const form = 'const' in schema ? `must be ${JSON.stringify(schema.const)}`
    : schema.enum ? `must be one of ${schema.enum.map((value: unknown) => JSON.stringify(value)).join(', ')}`
    : schema.format === 'date-time' ? 'must be an ISO 8601 time with a timezone, such as 2027-01-04T09:00:00Z'
    : typeof schema.type === 'string' ? `must be ${/^[aeiou]/.test(schema.type) ? 'an' : 'a'} ${schema.type}` : 'must match its form in tools/list'
  const limits = [schema.minimum !== undefined && `from ${schema.minimum}`, schema.maximum !== undefined && `up to ${schema.maximum}`,
    schema.minLength > 1 && `at least ${schema.minLength} characters`, schema.maxLength !== undefined && `at most ${schema.maxLength} characters`,
    schema.pattern && schema.pattern !== '\\S' && `matching ${schema.pattern}`].filter(Boolean)
  return form + (limits.length ? ` (${limits.join(', ')})` : '')
}

/** Names what the published input schema asks for and this call left out or got wrong. It never repeats a submitted value. */
export function argumentReasons(schema: JsonSchema, value: unknown, path = ''): string[] {
  if (typeof schema === 'boolean' || validateSchema(schema, value)) return []
  const shape = schema as Shape
  if (!shape.properties || !object(value)) return [`"${path || 'arguments'}" ${wanted(shape)}`]
  const at = (key: string) => path ? `${path}.${key}` : key
  return [
    ...(shape.required ?? []).filter((key: string) => !Object.hasOwn(value, key)).map((key: string) => `"${at(key)}" is missing: it ${wanted(shape.properties[key] ?? {})}`),
    ...Object.keys(value).flatMap(key => shape.properties[key] !== undefined ? argumentReasons(shape.properties[key], value[key], at(key)) : []),
    ...(path && shape.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(shape.properties, key)) ? [`"${path}" takes only ${Object.keys(shape.properties).join(', ')}`] : []),
  ]
}

/** The shared door refuses a badly formed call with a code alone. Say which argument, at Oncall's own edge of it. */
export async function explainArguments(request: Request, tools: ToolDefinition[], handle: (request: Request) => Promise<Response | null>): Promise<Response | null> {
  const copy = request.method === 'POST' && new URL(request.url).pathname === '/mcp' ? request.clone() : null
  const response = await handle(request)
  if (!copy || !response?.headers.get('content-type')?.startsWith('application/json')) { await copy?.body?.cancel(); return response }
  const text = await response.text()
  const answer = (body: string) => { const headers = new Headers(response.headers); headers.delete('content-length'); return new Response(body, { status: response.status, statusText: response.statusText, headers }) }
  if (!text.includes('invalid_arguments')) { await copy.body?.cancel(); return answer(text) }
  const body = JSON.parse(text), error = body.result?._meta?.['com.runeditrun/error']
  const call = await copy.json().catch(() => null) as { method?: string; params?: { name?: string; arguments?: unknown } } | null
  const tool = call?.method === 'tools/call' ? tools.find(row => row.name === call.params?.name) : undefined
  if (!tool || error?.code !== 'invalid_arguments' || error.reason) return answer(text)
  const given = object(call!.params!.arguments) ? call!.params!.arguments : {}
  const reasons = argumentReasons(tool.inputSchema, Object.fromEntries(Object.entries(given).filter(([key]) => Object.hasOwn((tool.inputSchema as Shape).properties ?? {}, key))))
  if (!reasons.length) return answer(text)
  error.reason = reasons.slice(0, 8).join('. ')
  body.result.content[0].text = JSON.stringify(error)
  return answer(JSON.stringify(body))
}
