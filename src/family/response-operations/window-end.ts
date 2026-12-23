import {declareFromAlert} from '../../response-policy/model.ts';
import {receiptForEvent} from '../../response-policy/receipts.ts';
import type {State} from './domain.ts';
import {outlivedWindow} from './imported-window.ts';
import {markWindowEnd} from './on-call-notifications/model.ts';

/** The minute sweep: an alert that opened in maintenance and is still open when it ends goes to the people on call then,
 * once, as if it had just arrived. Nothing more is known than that its monitor has sent no all-clear. The due index names
 * the alerts, so one whose maintenance ended long ago is never picked up later. */
export function lapseWindows(state: State, due: Set<string>, now: number) {
  for (const alert of state.alerts) if (due.has(alert.id)) {
    const event = outlivedWindow(state, alert, now);
    if (!event) continue;
    alert.suppressed = false;
    if ((alert.coordination?.state ?? 'open') === 'open') declareFromAlert(state, alert, event, receiptForEvent(state, event), new Date(now).toISOString());
    markWindowEnd(state, alert);
  }
}
