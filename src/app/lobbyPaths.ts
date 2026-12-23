import {legacyWorkspacePath, workspaceSections} from './paths';
import {returnPath, withReturn} from './return-path';

// The lobby has no app bundle. Canonicalize shared entry addresses without a session.
const script = `(() => {
  const path = (${legacyWorkspacePath.toString()})(new URL(location.href));
  if (!path) return;
  const target = new URL(path, location.origin);
  const known = ${JSON.stringify(['/on-call', ...workspaceSections.map(section => ['services','routing','team','move-in','archive'].includes(section) ? '/settings/' + section : '/' + section)])}.includes(target.pathname) || target.pathname.startsWith('/incidents/');
  if (known) history.replaceState(null, '', target.pathname + target.search);
  else location.replace(target.pathname + target.search);
})();`;
let hash: Promise<string> | undefined;

/** `asked` is the address the signed-out visitor opened, such as the alert in a page email. Sign-in brings them back to it. */
export async function lobbyPaths(response: Response, status: number, asked: string) {
  const back = returnPath(asked);
  if (!response.headers.get('content-type')?.startsWith('text/html')) return response;
  hash ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)).then(value => btoa(String.fromCharCode(...new Uint8Array(value))));
  const headers = new Headers(response.headers);
  headers.set('content-security-policy', (headers.get('content-security-policy') ?? "default-src 'none'") + `; script-src 'sha256-${await hash}'`);
  const document = new Response(response.body, {status: response.status === 200 ? status : response.status, headers});
  return document.body ? new HTMLRewriter().on('body', {element(body) {
    body.append(`<script>${script}</script>`, {html: true});
  }}).on('a.btn[href^="/signin"]', {element(link) {
    link.setAttribute('href', withReturn(link.getAttribute('href')!, back));
  }}).transform(document) : document;
}
