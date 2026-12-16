import {auditedDatabase, batchDatabase} from '../audit-database';

const owners = new WeakMap<D1Database, PageStarts>();
export function pageStarts(db: D1Database) {
  const owner = owners.get(db);
  if (!owner) throw Error('Missing installation workspace');
  return owner;
}

/** Writers never wait for a provider. A start waits for submitted writes,
 * then checks the primary again if another submission crossed its read. */
export class PageStarts {
  readonly db: D1Database;
  private generation?: string;
  private rotating?: {prior: string; next: string};
  private rotation?: Promise<void>;
  private turns = new Map<string, Promise<void>>();

  // A conditional terminal result cannot authorize a start. Keep it writable
  // even when the submitting instance's write generation has been retired.
  settlement() {
    return auditedDatabase(this.primary, {feature:'on-call',kind:'on-call.record',actor:{kind:'service',id:'on-call'},
      source:{kind:'door',id:'scheduled'},commits:0,storageFailed:false}).db;
  }

  // Serialize only preflight through invocation or release of the reserved
  // unit. In particular neither writers nor other starts await a response.
  async turn<T>(channel: string, open: () => Promise<T>) {
    const previous = this.turns.get(channel);
    let done!: () => void;
    const turn = new Promise<void>(resolve => {done = resolve;});
    this.turns.set(channel, turn);
    try {
      await previous;
      return await open();
    } finally {
      if (this.turns.get(channel) === turn) this.turns.delete(channel);
      done();
    }
  }
  private retire = true;
  private issued = 0;
  private pending = new Set<Promise<void>>();

  constructor(private ctx: DurableObjectState, private primary: D1Database) {
    this.db = batchDatabase(primary, statements => this.write(statements)).db;
    owners.set(this.db, this);
  }

  private async current() {
    const value = await this.primary.prepare('SELECT generation FROM oc_page_writer WHERE id=1').first<string>('generation');
    if (value === null) throw Error('Missing workspace write generation');
    // A displaced object must not adopt a replacement's generation.
    this.ctx.storage.kv.get('lastPageStart');
    return value;
  }

  private async write<T>(statements: D1PreparedStatement[]) {
    this.issued++;
    let done!: () => void;
    const pending = new Promise<void>(resolve => {done = resolve;});
    this.pending.add(pending);
    try {
      const {prior, next} = this.rotating ?? {prior: this.generation ??= await this.current(), next: null};
      // A stale transaction fails the id constraint and rolls back, audit
      // included. The successful path adds zero changes outside the audit.
      const check = this.primary.prepare(`INSERT INTO oc_page_writer(id,generation)
        SELECT 0,'' WHERE NOT EXISTS (SELECT 1 FROM oc_page_writer WHERE id=1 AND generation IN (?,?))`).bind(prior, next);
      return (await this.primary.batch<T>([...statements, check])).slice(0, -1);
    } catch (error) {
      this.generation = undefined;
      this.retire = true;
      throw error;
    } finally {
      this.pending.delete(pending);
      done();
    }
  }

  // On first start or a lost D1 reply, fence any still-uncommitted batch.
  // A delayed rotation can never replace a successor. No slot to unlock.
  private async rotate() {
    const issued = this.issued;
    const prior = await this.current(), next = crypto.randomUUID();
    if (this.pending.size || this.issued !== issued) return;
    // Writes submitted during rotation can commit on either side of its CAS.
    // A lost reply during this interval forces another rotation before dispatch.
    this.rotating = {prior, next};
    this.retire = false;
    try {
      const result = await this.primary.prepare('UPDATE oc_page_writer SET generation=? WHERE id=1 AND generation=?')
        .bind(next, prior).run();
      if (result.meta.changes !== 1) throw Error('Workspace writer changed');
      this.generation = next;
    } catch (error) {
      this.retire = true;
      this.generation = undefined;
      throw error;
    } finally {
      this.rotating = undefined;
    }
  }

  async invoke(eligible: () => Promise<boolean>, ready: () => boolean, start: () => Promise<Response>) {
    while (ready()) {
      if (this.pending.size) {await Promise.all(this.pending); continue;}
      if (this.retire || this.rotation) {
        await (this.rotation ??= this.rotate().finally(() => {this.rotation = undefined;}));
        continue;
      }
      const issued = this.issued;
      if (!await eligible()) break;
      if (issued !== this.issued) continue;
      // Access the object's own storage synchronously at invocation. D1 is
      // external to the object. The normal output gate also covers the request.
      if (!ready()) break;
      this.ctx.storage.kv.put('lastPageStart', crypto.randomUUID());
      return {response: start()};
    }
    return null;
  }
}
