import { useEffect,useRef,useState } from 'react';
import { App } from './App';
import { asData } from './types';

/** This gate is display-only. Every Core effect still requires the current
 * verified WorkOS cookie, tenant/project role and exact operation policy. */
type Identity={id:string;scope:string;role:'owner'|'collaborator'|'viewer'};
type View={kind:'checking'|'signed-out'|'unavailable'|'signing-out'|'logout-unknown'}|{kind:'verified';identity:Identity};
export function StagingSession(){
  const [view,setView]=useState<View>({kind:'checking'});
  const signingOut=useRef(false);
  const signOut=async()=>{
    if(signingOut.current)return;
    signingOut.current=true;setView({kind:'signing-out'});
    try{
      // Same-origin fetch supplies the real POST Origin. Never use a native
      // form whose no-referrer policy can suppress Origin, or follow an
      // unexpected external redirect. Unmount the private view immediately.
      const r=await fetch('/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(6000)});
      if(r.type==='opaqueredirect'||r.status===303){
        // A private upstream gate could also redirect, so only reopen the
        // signed-out route after Core independently confirms local denial.
        const status=await fetch('/api/whoami',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)});
        if(status.status===401&&asData(asData(await status.json()).error).code==='unauthenticated'){window.location.replace('/');return;}
      }
    }catch{/* local view is already closed; no false remote revoke claim */}
    setView({kind:'logout-unknown'});
  };
  useEffect(()=>{
    let stopped=false,checking=false,previous:Identity|null=null,controller:AbortController|null=null;
    const check=async()=>{
      if(stopped||checking||signingOut.current)return;
      checking=true;controller=new AbortController();
      const timer=setTimeout(()=>controller?.abort(),6000);
      try{
        const r=await fetch('/api/whoami',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:{accept:'application/json'}});
        if(stopped||signingOut.current)return;
        if(r.status===401||r.status===403){previous=null;setView({kind:'signed-out'});return;}
        if(!r.ok)throw Error('Staging identity unavailable');
        const row=asData(await r.json()),p=asData(row.principal);
        if(stopped||signingOut.current)return;
        const id=p.id,scope=p.authScope,role=p.roleCeiling;
        if(row.authMode!=='external'||row.authProvider!=='workos-authkit-staging'||typeof id!=='string'||typeof scope!=='string'||
          !/^wos:[a-f0-9]{32}:org_[A-Za-z0-9_]+$/.test(scope)||!id.startsWith(scope+':')||!/^user_[A-Za-z0-9_]{1,35}$/.test(id.slice(scope.length+1))||!['owner','collaborator','viewer'].includes(String(role))||id.length>128)throw Error('Invalid staging identity');
        const identity:Identity={id,scope,role:role as Identity['role']};
        if(previous&&(previous.id!==id||previous.scope!==scope)){previous=null;setView({kind:'signed-out'});stopped=true;return;}
        previous=identity;setView({kind:'verified',identity});
      }catch{if(!stopped&&!signingOut.current)setView({kind:'unavailable'});}
      finally{clearTimeout(timer);checking=false;controller=null;}
    };
    const focus=()=>{if(!document.hidden)void check();};
    void check();const interval=setInterval(focus,15000);
    window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);
    return()=>{stopped=true;controller?.abort();clearInterval(interval);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);};
  },[]);
  if(view.kind==='verified')return <App key={view.identity.id+':'+view.identity.role} onStagingSignOut={()=>void signOut()} stagingIdentity={view.identity}/>;
  return <main className="staging-signin"><section aria-label="Private WorkOS staging">
    <p className="tiny-label">AGENT MERLIN · PRIVATE STAGING</p>
    <h1>Merlin</h1>
    {view.kind==='checking'?<p role="status">Checking your staging session…</p>:view.kind==='signing-out'?<p role="status">Closing your private workspace…</p>:view.kind==='logout-unknown'?<>
      <p role="alert">Your local view is closed, but server sign-out could not be confirmed. Reload to check the current session.</p><a className="button primary" href="/">Check session</a>
    </>:view.kind==='signed-out'?<>
      <p>Sign in with your enrolled WorkOS account to open your private workspace.</p>
      <a className="button primary" href="/auth/login">Sign in to Merlin</a>
    </>:<>
      <p role="alert">The authenticated staging service is unavailable. No local fixture was substituted.</p>
      <a className="button primary" href="/">Try again</a>
      <a className="text-button" href="/auth/login">Sign in again</a>
    </>}
  </section></main>;
}
