import { cloudflare } from '@cloudflare/vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { archiveOutputGuard } from '@runeditrun/rer/archive-output'
import { docsSite } from './src/docs/build/plugin.ts'
import { demoSockets } from './src/modules/demo/vite.mjs'
import { workspaceShellBuild } from './scripts/build-workspace-shell.ts'
import pkg from './package.json' with { type: 'json' }

// A checkout supplies its public commit identity even without hosted bindings.
const sourceSha = (() => {
 try {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  return /^[a-f0-9]{40}$/.test(sha) ? sha : null;
 } catch { return null; }
})();

// Bind only public field facts at build time; the root contract is not a served
// development source and no account inspection is performed.
const fieldProof = readFileSync('CONTRACT.md','utf8').split('## Field proof register\n')[1].split('\n## ')[0]
 .split('\n').filter(line=>/^\| R-\d+ \|/.test(line)).map(line=>{
  const [id,,,state,date]=line.split('|').slice(1,-1).map(cell=>cell.trim());
  return {id,state:state==='passed'?'passed':'not run',date:state==='passed'&&date?date:null};
 });

// Only the server entry receives the company's roster.
const { content } = JSON.parse(readFileSync('src/first-run.json', 'utf8'))

// Only `vite dev` loads the local-only entry and the checkout's dev key; a build
// keeps src/server.ts and never sees either (rer build checks its output).
const local = (name: string) => process.env[name] ? { [name]: process.env[name] } : {}
const serve = { main: './src/server.dev.ts', vars: { ...local('INBOUND_EMAIL_DOMAIN'), ...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES') } }

// `vite dev` serves only the folders the app is built from (and what they
// import), never the rest of the checkout: not rer's private folders (the dev
// key, installer state), export archives, settings or local data.
const server = { fs: { allow: ['src', 'public', 'node_modules'], deny: ['**/src/first-run.json', '**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer'] } }

export default defineConfig(({ command, isPreview }) => ({ server, environments: { ssr: { define: { __ONCALL_FIRST_CONTENT__: JSON.stringify(content ?? null) }, build: { minify: 'oxc' } } }, define: { __ONCALL_SOURCE_SHA__: JSON.stringify(sourceSha), __ONCALL_FIELD_PROOF__: JSON.stringify(fieldProof), __ONCALL_RELEASE__: JSON.stringify({ package: pkg.name, version: pkg.version }) }, plugins: [demoSockets(), cloudflare({ inspectorPort: false, viteEnvironment: { name: 'ssr' }, persistState: { path: process.env.RER_STATE_DIR ?? '.wrangler/state' }, ...(command === 'serve' && !isPreview ? { config: serve } : process.env.RER_DEV_ORIGIN ? { config: { vars: local('RER_DEV_ORIGIN') } } : {}) }), docsSite(), tanstackStart(), react(), archiveOutputGuard(), workspaceShellBuild()] }))
