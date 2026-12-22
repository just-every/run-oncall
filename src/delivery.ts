import { fail } from './family/response-operations/domain'
export const pagingRefusal = 'Paging is off on this older door. To page the person on call, use Page who is on call on the incident. Sending here requires an independent standby and a passed drill with real phones. Keep your existing pager.'
export function deliver():never { return fail(pagingRefusal,409) }
