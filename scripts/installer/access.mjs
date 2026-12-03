import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localCliProof } from '@runeditrun/rer/adapter-auth';
import { refuse } from '@runeditrun/rer/errors';
import { appFetch } from '@runeditrun/rer/internal/onboarding/app-fetch.mjs';
import { isLoopbackHost } from '../../src/modules/operator-auth/loopback.mjs';
import { restoreAdministrator } from '../../src/first-services.mjs';

const text = (value, max) => typeof value === 'string' && value.length > 0 && value === value.trim() && value.length <= max;
export function setupMembers(raw) {
 if (raw === undefined || raw === '') return [];
 let members;
 try { members = JSON.parse(raw); } catch { throw refuse('ONCALL_MEMBERS must be a JSON list.'); }
 const valid = member => member && Object.keys(member).length === 3 && text(member.name, 100) &&
  ['admin','responder','viewer','stakeholder'].includes(member.role) && text(member.password, 200) && member.password.length >= 12;
 if (!Array.isArray(members) || members.length > 50 || !members.every(valid) || new Set(members.map(m => m.name)).size !== members.length)
  throw refuse('ONCALL_MEMBERS takes up to 50 unique workspace logins with a name, role and a 12–200 character password.');
 return members;
}

export async function prepareWorkspaceAccess({root, origin, vars, ownerClaimed, signal}, members) {
 const url = new URL(origin);
 if (url.protocol !== 'http:' || !isLoopbackHost(url.hostname) || !vars.SESSION_SECRET)
  throw refuse('Workspace access requires the private setup listener.');
 const request = (path, body, headers = {}) => appFetch(new URL(path, origin), {
  method: body === undefined ? 'GET' : 'POST', signal, redirect: 'manual',
  headers: {origin, 'content-type':'application/json', ...headers}, body: JSON.stringify(body),
 });
 function check(response, path, status) {
  if (response.status !== status) throw refuse(`Preparing workspace access: ${path} returned HTTP ${response.status}.`);
  return response;
 }
 function session(response) {
  const cookie = response.headers.getSetCookie().map(line => line.split(';', 1)[0]).join('; ');
  if (!cookie) throw refuse('Local sign-in did not issue a session.');
  return {cookie};
 }
 async function verifyExisting(member) {
  // An exact retry must prove the original login and role.
  const retry = check(await request('/api/login', {name:member.name, password:member.password}), '/api/login', 200);
  const teammate = session(retry);
  try {
   const current = (await retry.json()).member;
   if (current.name !== member.name || current.role !== member.role || current.active !== true)
    throw refuse('The existing workspace login has different access.');
  } finally { check(await request('/api/logout', {}, teammate), '/api/logout', 200); }
 }
 const login = await request('/auth/local/cli-session', {}, {'x-rer-local-cli':localCliProof(vars.SESSION_SECRET)});
 const owner = session(check(login, '/auth/local/cli-session', 303));
 try {
  const identity = await check(await request('/auth/session', undefined, owner), '/auth/session', 200).json();
  if (identity.operator?.role !== 'owner' || identity.operator.email !== vars.OWNER_EMAIL.trim().toLowerCase())
   throw refuse('Local sign-in did not select the configured owner.');
  // Older checkouts can have a native owner after the bootstrap token is retired.
  if (!ownerClaimed) {
   check(await request('/setup', undefined, owner), '/setup', 303);
   const {content} = JSON.parse(await readFile(join(root, 'src/first-run.json'), 'utf8'));
   const id = restoreAdministrator(content);
   if (id) {
    const current = await check(await request('/api/session', undefined, owner), '/api/session', 200).json();
    if (current.member?.id !== id) check(await request('/api/identity-link', {
     confirm:true, adminMapping:id, displayName:identity.operator.displayName,
    }, owner), '/api/identity-link', 200);
   }
  }
  if (!members.length) return;
  const state = await check(await request('/api/state', undefined, owner), '/api/state', 200).json();
  const pending = [];
  // Check every known collision before creating accounts for this setup run.
  for (const member of members) {
   const matches = state.members.filter(current => current.name === member.name);
   const [current] = matches;
   if (current && (matches.length !== 1 || current.role !== member.role || current.active !== true))
    throw refuse('The existing workspace login has different access.');
   pending.push({member, current});
  }
  for (const {member, current} of pending) {
   if (current) {
    const password = await request('/api/password', {member: current.id, password: member.password, createOnly: true, role: member.role}, owner);
    if (password.status === 200) continue;
    check(password, '/api/password', 409);
    await verifyExisting(member);
    continue;
   }
   const created = await request('/api/members', member, owner);
   if (created.status === 201) continue;
   check(created, '/api/members', 409);
   await verifyExisting(member);
  }
 } finally { check(await request('/auth/signout', {}, owner), '/auth/signout', 204); }
}
