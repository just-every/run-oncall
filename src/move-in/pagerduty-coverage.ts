import { fail, type State } from '../family/response-operations/domain'
import { validateSchedule } from '../family/response-operations/schedules'
import { compare, crossesOffsetChange } from './equivalence'
import { wall } from './rotations'

export const nativeId = (id:string) => 'pagerduty:' + id
const instant = (value:string) => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('Missing or invalid schedule instant')
  return new Date(value).toISOString()
}

/** One window per local day. A restriction that runs past midnight continues in
 * the next day's window; turns advance by elapsed time, so the holder is the same. */
function windowsOf(restriction:any) {
  if (!restriction) return [{weekdays:[],startHour:0,endHour:24}]
  if(Object.keys(restriction).some(key=>!['type','start_day_of_week','start_time_of_day','duration_seconds'].includes(key)))
    fail('Unknown restriction fields; coverage could differ')
  const daily = restriction.type === 'daily_restriction', day = restriction.start_day_of_week
  if (!daily && (restriction.type !== 'weekly_restriction' || !Number.isInteger(day) || day < 1 || day > 7))
    fail('Unsupported restriction type or day')
  if (!/^([01]\d|2[0-3]):00:00$/.test(restriction.start_time_of_day)) fail('Restriction starts between whole hours')
  const startHour = Number(restriction.start_time_of_day.slice(0,2)), hours = restriction.duration_seconds / 3600
  if (!Number.isInteger(hours) || hours < 1) fail('Restriction ends between whole hours')
  if (hours > (daily ? 24 : 168)) fail('Restriction is longer than its day or week')
  const windows = []
  for (let from = startHour; from < startHour + hours; from = (Math.floor(from / 24) + 1) * 24) {
    const after = Math.floor(from / 24)
    windows.push({weekdays:daily ? [0,1,2,3,4,5,6] : [(day + after) % 7], startHour:from % 24, endHour:Math.min(24, startHour + hours - after * 24)})
  }
  return windows
}

/** PagerDuty's last applicable layer wins. Restrictions use local time while
 * elapsed turns advance from rotation_virtual_start, including across DST. */
export function adoptCoverage(input:any, overrides:any[], services:string[], state:State, ids:Map<string,string>) {
  if (!services.length) fail('No exported service targets this schedule through an escalation policy')
  if (!Array.isArray(input.schedule_layers) || !input.schedule_layers.length) fail('Schedule layer details are missing')
  const memberId = (id:string) => ids.get(id) ?? nativeId(id)
  const layers = [...input.schedule_layers].reverse().flatMap(layer => {
    if(!layer || typeof layer!=='object') fail('Schedule needs a complete layer detail')
    const allowed=['id','name','start','end','users','rotation_virtual_start','rotation_turn_length_seconds','restrictions','rendered_schedule_entries','rendered_coverage_percentage']
    const unknown=Object.keys(layer).filter(key=>!allowed.includes(key))
    if(unknown.length) fail('Unsupported schedule layer fields: '+unknown.join(', '))
    if (!Array.isArray(layer.users) || !layer.users.length || layer.users.some((row:any)=>typeof row?.user?.id!=='string')) fail('Missing ordered layer users')
    const periodDays = layer.rotation_turn_length_seconds / 86400
    if (!Number.isInteger(periodDays)) fail('Oncall rotation intervals must be whole days')
    const anchor=instant(layer.rotation_virtual_start)
    if(Date.parse(anchor)%60000!==0) fail('Native rotation anchors have minute precision. The source anchor falls between minutes.')
    const rotation = {anchorLocal:wall(anchor,'UTC'),periodDays,
      members:layer.users.map((row:any)=>memberId(row.user.id)),ambiguity:'reject'}
    const restrictions = layer.restrictions ?? []
    if (!Array.isArray(restrictions)) fail('Invalid layer restrictions')
    const windows = (restrictions.length ? restrictions : [null]).flatMap(windowsOf)
    return windows.map((window:any,index:number)=>({
      id:windows.length > 1 ? layer.id + '.' + (index+1) : layer.id, name:layer.name ?? layer.id, role:'primary',
      kind:restrictions.length ? 'business' : periodDays===1 ? 'daily' : periodDays===7 ? 'weekly' : 'custom',
      start:instant(layer.start),end:layer.end == null ? null : instant(layer.end),rotation,
      timezone:input.time_zone,rotationTimezone:'UTC',...window,holidayCalendars:[],holidayAction:'next',ptoAction:'gap',
    }))
  })
  const start = layers.map(row=>row.start).sort()[0], end = layers.every(row=>row.end) ? layers.map(row=>row.end).sort().at(-1) : null
  const idle = {anchorLocal:layers[0].rotation.anchorLocal,periodDays:1,members:[],ambiguity:'reject'}
  if(overrides.some(o=>typeof o.user?.id!=='string')) fail('Override needs a person reference')
  const schedule = validateSchedule({id:nativeId(input.id),name:input.name,timezone:input.time_zone,revision:1,
    service:services[0],...(services.length>1?{services}:{}),validFrom:start,validUntil:end,primary:idle,backup:idle,layers,
    overrides:overrides.map(o=>({id:o.id,role:'primary',member:memberId(o.user.id),start:instant(o.start),end:instant(o.end)}))},state)
  const horizon=new Date(Math.min(Date.parse(end??'2100-12-31'),Date.parse(start)+366*86400000)).toISOString()
  const needsOffsetEvidence=crossesOffsetChange(input.time_zone,start,horizon)
  if (needsOffsetEvidence && !input.final_schedule?.rendered_schedule_entries?.length)
    fail('This zone changes offset. Include final schedule entries covering a clock change before adopting.')
  if (input.final_schedule?.rendered_schedule_entries?.length) {
    const result = compare(schedule,'pagerduty',input.final_schedule,ids,state.members)
    if(needsOffsetEvidence && (!result.from || !result.to || !crossesOffsetChange(input.time_zone,result.from,result.to)))
      fail('The saved comparison window does not span a UTC offset change')
    if (result.status!=='equivalent-in-window') fail('Saved final coverage differs from the proposed native rota')
  }
  return schedule
}
