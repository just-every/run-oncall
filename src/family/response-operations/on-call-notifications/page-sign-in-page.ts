import {privatePage} from './consent-page'

/** The capability stays in the fragment: never in a path, a referrer or this page. Someone already signed in goes straight on. */
export const signInPage = () => privatePage('Open your page · Oncall', `
<h1>You were paged</h1>
<p>Sign in to see the alert and acknowledge it. This works once, for the address that received the email, and signs you in on this device for 12 hours.</p>
<div hidden><button>Sign in and open the alert</button></div>
<p role="status"></p><noscript>Enable JavaScript to sign in.</noscript>`, `
const token=location.hash.slice(1), actions=document.querySelector('article div'), statusLine=document.querySelector('[role=status]')
history.replaceState(null,'',location.pathname)
const go=path=>location.replace(/^\\/(alerts|incidents)\\/[^/]+$/.test(path)?path:'/')
const target=()=>{try{return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(token.split('.')[0].replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)))).open}catch{return '/'}}
const start=async()=>{
  if(!token){statusLine.textContent='Open the private link from your page email.';return}
  const current=await fetch('/api/session').then(r=>r.json()).catch(()=>null)
  if(current&&current.member)return go(target())
  actions.hidden=false
}
actions.firstElementChild.onclick=async event=>{
  event.target.disabled=true
  try{
    const result=await fetch(location.pathname,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({token})})
    const answer=await result.json()
    if(!result.ok)throw Error(answer.error)
    go(answer.open)
  }catch(error){statusLine.textContent=(error.message||'Sign-in did not work')+'.';event.target.disabled=false}
}
start()
`)
