import type {Bindings} from '../../../auth.server';
import {ownerAddress, pagingMail} from '../../../mail.server.mjs';
import {normalizeEmail} from '../../../modules/operator-auth/index.mjs';
import type {MailMessage, MailSender} from '../../../modules/operator-auth/index.mjs';
import {escapeHtml} from '../../../modules/operator-auth/http.mjs';
import type {State} from '../domain';
import type {DueEmail} from './model';

type Mail = NonNullable<ReturnType<typeof pagingMail>>;
type Attempt = {id: string; statement: D1PreparedStatement; message: MailMessage | null};

async function verifiedOwner(db: D1Database, env: Bindings) {
  const address = ownerAddress(env);
  if (!address) return null;
  const owner = await db.prepare(`SELECT l.member_id AS member, (
    EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_tokens t ON t.id=s.source_token_id
      WHERE s.operator_id=o.id AND s.kind='native' AND t.operator_id=o.id AND t.operator_version=o.version
      AND t.kind='magic' AND t.consumed_at IS NOT NULL AND t.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM oc_owner_claims c JOIN oa_sessions s ON s.id=c.session_id
      WHERE c.completed=1 AND c.operator_id=o.id AND c.email=o.email AND s.kind='oidc')
    ) AS verified
    FROM oa_operators o JOIN operator_members l ON l.operator_id=o.id
    WHERE o.email=? AND o.role='owner' AND o.status='active'`).bind(address).first<{member: string; verified: number}>();
  return owner && {...owner, address};
}

export async function claimEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State, due: DueEmail[], token: string, at: number): Promise<Attempt[]> {
  if (!due.length) return [];
  const owner = mail.mode === 'owner' ? await verifiedOwner(db, env) : null;
  const members = new Map(state.members.map(member => [member.id, member]));
  const services = new Map(state.services.map(service => [service.id, service.name]));
  const titles = new Map(state.events.map(event => [event.id, event.title]));
  return due.map(({alert, run, record}) => {
    const id = 'email:' + record.id;
    const member = members.get(record.member!);
    let address: string | undefined;
    try { address = normalizeEmail(record.contact?.address); } catch { /* The contact cannot be mailed. */ }
    const refusal = mail.mode === 'owner' && owner?.member !== member?.id
      ? 'owner-only mail'
      : !member?.active || member.erased ? 'Recipient is no longer active'
      : mail.mode === 'owner' && (!owner?.verified || owner.address !== address) ? "Email rule must use the owner's verified address"
      : !address ? 'Email rule has an invalid address' : null;
    const message = refusal ? null : pageMessage(env, id, address!, titles.get(alert.events[0])!, services.get(run.policy.service) ?? run.policy.service, run.urgency, alert.id);
    // A run advance and its mail claim share the workspace revision fence.
    // Overlapping jobs and acknowledgment therefore cannot claim the same rule twice.
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {id, statement, message};
  });
}

function pageMessage(env: Bindings, id: string, to: string, title: string, service: string, urgency: string, alert: string): MailMessage {
  const link = new URL('/alerts/' + encodeURIComponent(alert), env.AUTH_ORIGIN).href;
  const heading = title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const text = `${heading}\nService: ${service}\nUrgency: ${urgency}\n\nOpen alert: ${link}`;
  return {
    deliveryId: id, from: env.MAIL_FROM!, to: [to],
    subject: 'Oncall page: ' + heading.slice(0, 180), text,
    html: `<p>${escapeHtml(heading)}</p><p>Service: ${escapeHtml(service)}<br>Urgency: ${escapeHtml(urgency)}</p><p><a href="${escapeHtml(link)}">Open alert</a></p>`,
    headers: {},
  };
}

export async function sendClaimedEmailPages(db: D1Database, sender: MailSender, attempts: Attempt[], results: D1Result[]) {
  const settlements = await Promise.all(attempts.map(async ({id, message}, index) => {
    if (!message || results[index].meta.changes !== 1) return;
    let accepted = false, providerRef: string | null = null, detail = 'Mail provider could not accept this page';
    try {
      const result = await sender.send(message);
      accepted = result.status === 'accepted';
      providerRef = accepted ? result.providerMessageId : null;
      if (result.status === 'uncertain') detail = 'Mail provider outcome unknown';
    } catch { /* Never retain provider bodies or recipient addresses in the delivery log. */ }
    return db.prepare("UPDATE oc_page_deliveries SET status=?,provider_ref=?,detail=?,updated_at=? WHERE id=? AND status='sending'")
      .bind(accepted ? 'sent' : 'failed', providerRef, accepted ? null : detail, Date.now(), id);
  }));
  const writes = settlements.filter(statement => statement !== undefined);
  if (writes.length) await db.batch(writes);
}

export async function closeInterruptedEmailPages(db: D1Database, at: number) {
  // Avoid writing an audit transaction when no interrupted attempt exists.
  if (!await db.prepare("SELECT 1 FROM oc_page_deliveries WHERE status='sending' AND id LIKE 'email:%' AND updated_at<? LIMIT 1").bind(at - 300_000).first()) return;
  await db.prepare("UPDATE oc_page_deliveries SET status='failed',detail='Mail provider outcome unknown',updated_at=? WHERE status='sending' AND id LIKE 'email:%' AND updated_at<?")
    .bind(at, at - 300_000).run();
}
