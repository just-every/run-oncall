import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
export const setup = JSON.parse(readFileSync(new URL('./setup.json', import.meta.url), 'utf8'));
// One sign-in for the invented people, new at every run.
setup.start.password = randomBytes(16).toString('hex');
