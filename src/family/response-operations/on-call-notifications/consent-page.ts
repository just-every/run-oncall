// Keep the mailbox capability out of HTTP paths, referrers and page content.
// Opening a link (including by a mail scanner) cannot change a rule.
export function privatePage(title: string, article: string, script: string) {
  const nonce = crypto.randomUUID()
  return new Response(`<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f3f5f8;color:#172033;font:17px/1.55 system-ui,sans-serif}
main{max-width:36rem;margin:10vh auto;padding:0 20px}header{font-weight:700;margin-bottom:24px}
article{background:white;border:1px solid #ccd3dc;border-radius:16px;padding:clamp(20px,5vw,36px)}
h1{font-size:1.8rem;line-height:1.2;margin:0}p{color:#415169}
div{display:flex;flex-wrap:wrap;gap:12px;margin-top:24px}button{cursor:pointer;padding:12px 16px;border-radius:8px;border:1px solid #334155;background:#334155;color:white;font:inherit;font-weight:600}
button+button{background:white;color:#243348}button:focus-visible{outline:3px solid #2563eb;outline-offset:3px}
button:disabled{opacity:.6}p:empty,[hidden]{display:none}
</style></head><body><main><header>Oncall</header><article>
${article.trim()}
</article></main><script nonce="${nonce}">
${script.trim()}
</script></body></html>`, {headers:{
    'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'no-referrer','Cache-Control':'no-store',
    'Content-Security-Policy':`default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
  }})
}

/** `own` is the company's own mail service: it pages this address already, and the choice lets those mails sign the reader in. */
export const consentPage = (own: boolean) => privatePage('High-urgency email · Oncall', `
<h1>${own ? 'Confirm your mailbox' : 'High-urgency email'}</h1>
<p>${own ? 'High-urgency alerts are mailed to this address. Confirm that you read it, and each of those mails carries a private link that signs you in once, so you can answer.'
  : 'Get an email when you’re paged for a high-urgency alert. Each email includes the alert title, service and a link.'} They come from the address that sent you this link: let it make a sound on your phone at night, also when the phone is on silent.</p>
<p id="times"></p>
<p>This choice covers high-urgency email pages for this address only. Stopping them leaves other rules and texts to the installation owner unchanged. Keep the link to stop these pages later.${own ? ' If you did not expect to be paged, stop them now.' : ''}</p>
<div hidden><button value="on">${own ? 'Confirm this mailbox' : 'Turn on email pages'}</button><button value="off">Stop email pages</button></div>
<p role="status"></p><noscript>Enable JavaScript to save your choice.</noscript>`, `
const token=location.hash.slice(1), actions=document.querySelector('article div'), statusLine=document.querySelector('[role=status]')
history.replaceState(null,'',location.pathname)
const send=async choice=>{
  const result=await fetch(location.pathname,{method:'POST',credentials:'omit',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify({token,choice})})
  if(!result.ok)throw Error()
  return result.json()
}
if(!token) statusLine.textContent='Open the private link from your email.'
else{
  // Nobody can agree before the page says when mails come. Stopping never waits for that.
  actions.hidden=false;actions.firstElementChild.hidden=true
  send('read').then(({times})=>{document.querySelector('#times').textContent='When you are paged, you are mailed '+times+'.';actions.firstElementChild.hidden=false})
    .catch(()=>{statusLine.textContent='This link cannot turn pages on now. Reload the page or ask for a new link.'})
}
for(const button of actions.children) button.onclick=async()=>{
  for(const item of actions.children)item.disabled=true
  try{
    const {enabled}=await send(button.value)
    statusLine.textContent=enabled?'${own ? 'Mailbox confirmed. Your next page mail can sign you in.' : 'High-urgency email pages are on.'}':'High-urgency email pages are off for this address. Other rules and owner texts are unchanged.'
    actions.firstElementChild.hidden=true
    actions.hidden=!enabled
  }catch{statusLine.textContent='Choice not saved. Check the original link or ask for a new one.'}
  finally{for(const item of actions.children)item.disabled=false}
}
`)
