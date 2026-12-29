import { useEffect,useRef,useState } from 'react';
import type { FormEvent } from 'react';
import { App } from './App';
import { asData } from './types';
type Identity={id:string;scope:string;role:'owner';canCreateProject:false};
/** Dedicated Fly-admin private review build. Display gate only: every API
 * and approved preview is authenticated again by the separate Core owner
 * cookie. No local fixture or bearer-token fallback. */
export function HostedOwnerReviewSession(){
  const [identity,setIdentity]=useState<Identity|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const code=useRef<HTMLInputElement>(null),signingOut=useRef(false);
  async function check(){
    try{const r=await fetch('/api/whoami',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
      if(signingOut.current)return;
      if(!r.ok){setIdentity(null);setChecked(true);return;}
      const row=asData(await r.json()),p=asData(row.principal);
      if(row.authMode!=='external'||row.authProvider!=='private-owner-review'||typeof p.authScope!=='string'||!/^mreview:[a-f0-9]{32}$/.test(p.authScope)||p.id!==p.authScope+':owner'||p.roleCeiling!=='owner'||p.canCreateProject!==false)throw Error();
      setIdentity({id:String(p.id),scope:p.authScope,role:'owner',canCreateProject:false});setChecked(true);
    }catch{if(!signingOut.current){setIdentity(null);setChecked(true);}}
  }
  useEffect(()=>{let active=true;const update=()=>{if(active&&!document.hidden&&!signingOut.current)void check();};update();const timer=setInterval(update,5000);window.addEventListener('focus',update);document.addEventListener('visibilitychange',update);return()=>{active=false;clearInterval(timer);window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);};},[]);
  async function signIn(event:FormEvent){event.preventDefault();if(busy||!code.current)return;const value=code.current.value.trim();code.current.value='';setError('');setBusy(true);
    try{
      const r=await fetch('/auth/login',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'manual',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:value}),signal:AbortSignal.timeout(6000)});
      if(r.type!=='opaqueredirect'&&r.status!==303)throw Error();
      await check();
      // Even a private upstream sign-in redirect is not app authorization.
      const status=await fetch('/api/whoami',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!status.ok)throw Error();
    }catch{setError('That review code was not accepted. Ask the owner for a fresh review session.');}finally{setBusy(false);}}
  async function signOut(){if(signingOut.current)return;signingOut.current=true;setIdentity(null);setBusy(true);setError('');try{
    await fetch('/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
    const r=await fetch('/api/whoami',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
    if(r.status!==401)throw Error();setError('Review session ended.');
    }catch{setError('The private view is closed. Server sign-out could not be confirmed; the short session expires automatically.');}finally{setBusy(false);}}
  if(identity)return <App key={identity.id} stagingIdentity={identity} onStagingSignOut={()=>void signOut()}/>;
  return <main className="staging-signin"><section aria-label="Private owner review"><p className="tiny-label">AGENT MERLIN · PRIVATE REVIEW</p><h1>Merlin</h1>
    {!checked?<p role="status">Checking your private session…</p>:<><p>Enter your one-time owner review code. This session is private and expires automatically.</p><form onSubmit={signIn}><label className="field"><span>One-time review code</span><input ref={code} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={43} minLength={22} required aria-label="One-time review code" disabled={busy||signingOut.current}/></label><button className="button primary full" type="submit" disabled={busy||signingOut.current}>Open Merlin</button></form>{error&&<p role="alert">{error}</p>}</>}
    </section></main>;
}
