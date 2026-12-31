import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { ModelClient, ModelProvider, RemoteModelProvider, ModelStatus } from './model-client.ts';

const choices:Readonly<Record<RemoteModelProvider,{title:string;example:string;keys:string}>>={
  openrouter:{title:'OpenRouter',example:'openai/gpt-4o-mini',keys:'https://openrouter.ai/settings/keys'},
  openai:{title:'OpenAI',example:'gpt-4o-mini',keys:'https://platform.openai.com/api-keys'},
  gemini:{title:'Google Gemini',example:'gemini-2.5-flash',keys:'https://aistudio.google.com/apikey'},
};
const statusText:Record<ModelStatus['state'],string>={disconnected:'Not connected',configured:'Key connected · ready to test',ready:'Connected',busy:'Replying',error:'Check connection'};
const format=(error:unknown)=>error instanceof Error?error.message:'Could not complete the request.';
export function ModelSettings({client,status,onStatus}:{client:ModelClient;status:ModelStatus;onStatus:(status:ModelStatus)=>void}){
  const [provider,setProvider]=useState<ModelProvider>(status.localAvailable?'local-cpu':'openrouter'),[model,setModel]=useState(''),[apiKey,setApiKey]=useState(''),[dataShare,setDataShare]=useState(false),[charges,setCharges]=useState(false),[localConsent,setLocalConsent]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[testReply,setTestReply]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>{pending.current?.abort();},[client]);
  const run=async(action:(signal:AbortSignal)=>Promise<void>)=>{
    if(pending.current)return;const controller=new AbortController();pending.current=controller;setBusy(true);setError('');
    try{await action(controller.signal);}catch(e){if(!controller.signal.aborted)setError(format(e));}finally{if(pending.current===controller){pending.current=null;if(!controller.signal.aborted)setBusy(false);}}
  };
  const configure=(event:FormEvent)=>{
    event.preventDefault();
    if(provider==='local-cpu'){
      if(!status.localAvailable||!localConsent)return;
      void run(async signal=>{const result=await client.configure({provider:'local-cpu',model:'merlin-local',confirmLocalCompute:true},signal);if(!signal.aborted)onStatus(result);});
      return;
    }
    if(!status.byokAvailable||!dataShare||!charges||!apiKey.trim()||!model.trim())return;
    void run(async signal=>{try{const result=await client.configure({provider,model:model.trim(),apiKey:apiKey.trim(),confirmDataShare:true,confirmCharges:true},signal);if(!signal.aborted)onStatus(result);}finally{setApiKey('');}});
  };
  if(!status.enabled||!status.localAvailable&&!status.byokAvailable)return <p className="muted">This workspace has no model connection service.</p>;
  return <div aria-label="Model settings">
    <p className="muted">{status.localAvailable?'Use Merlin’s limited local CPU test model; it is not Codex.': 'Connect an API key from your own account. Merlin has no bundled key.'}</p>
    {status.state==='disconnected'?<form onSubmit={configure}>
      <label className="field"><span>Provider</span><select aria-label="Model provider" value={provider} onChange={e=>{setProvider(e.target.value as ModelProvider);setModel('');setApiKey('');setLocalConsent(false);}}>{status.localAvailable&&<option value="local-cpu">Local CPU model</option>}{status.byokAvailable&&Object.entries(choices).map(([id,choice])=><option key={id} value={id}>{choice.title}</option>)}</select></label>
      {provider==='local-cpu'?<>
        <p className="fine-print">Messages and selected context stay with this host for model inference, with a limited number of requests. No third-party model provider or Codex connection is used.</p>
        <label style={{display:'flex',gap:10,alignItems:'flex-start',margin:'12px 0',fontSize:13}}><input type="checkbox" checked={localConsent} onChange={e=>setLocalConsent(e.target.checked)}/> <span>I agree to use this host's compute resources for local model replies.</span></label>
        <button className="button primary full" disabled={busy||!localConsent||!status.localAvailable}>Connect model</button>
      </>:<>
      <label className="field"><span>Model ID</span><input type="text" value={model} aria-label="Model ID" maxLength={180} placeholder={choices[provider].example} autoComplete="off" required onChange={e=>setModel(e.target.value)}/></label>
      <label className="field"><span>API key <a href={choices[provider].keys} target="_blank" rel="noreferrer">Get a key</a></span><input type="password" value={apiKey} aria-label="Model API key" autoComplete="off" spellCheck={false} maxLength={512} required onChange={e=>setApiKey(e.target.value)}/></label>
      <label style={{display:'flex',gap:10,alignItems:'flex-start',margin:'12px 0',fontSize:13}}><input type="checkbox" checked={dataShare} onChange={e=>setDataShare(e.target.checked)}/> <span>Allow my messages and selected object details to be sent to this provider.</span></label>
      <label style={{display:'flex',gap:10,alignItems:'flex-start',margin:'12px 0',fontSize:13}}><input type="checkbox" checked={charges} onChange={e=>setCharges(e.target.checked)}/> <span>I understand my provider may charge my account for replies.</span></label>
      <button className="button primary full" disabled={busy||!dataShare||!charges||!model.trim()||!apiKey.trim()}>Connect model</button>
      <p className="fine-print">The key and conversation expire after 30 minutes. No automatic model calls.</p>
      </>}
    </form>:<div>
      <div className="data-pair"><span>{status.provider==='local-cpu'&&status.state==='configured'?'Local model connected · ready to test':statusText[status.state]}</span><strong>{status.provider==='local-cpu'?'Local CPU model':status.provider&&choices[status.provider].title}</strong></div>
      <div className="data-pair"><span>Model</span><code>{status.model}</code></div>
      <p className="muted">{status.verified?(status.source==='local-cpu'?'A local model response confirmed this connection.':'A real model response confirmed this connection.'):status.source==='fixture'?'Test transport, no provider verification.':status.source==='local-cpu'?'Send a test reply to verify local inference.':'Send a test reply to verify this connection.'} {status.remainingAttempts??0} requests left{status.provider==='local-cpu'?' in this bounded model review; reconnecting does not reset the shared limit.':' before reconnecting.'}</p>
      <button className="button primary full" disabled={busy||status.state==='busy'||!status.remainingAttempts} onClick={()=>void run(async signal=>{setTestReply('');try{const r=await client.reply('Say hello in one short sentence.',null,signal);if(!signal.aborted)setTestReply(r.reply);}finally{const v=await client.status(signal);if(!signal.aborted)onStatus(v);}})}>Send test reply</button>
      {testReply&&<p role="status">{testReply}</p>}
      <button className="button secondary full" disabled={busy} onClick={()=>void run(async signal=>{const v=await client.disconnect(signal);if(!signal.aborted){setTestReply('');onStatus(v);}})}>Disconnect</button>
    </div>}
    {error&&<p className="error" role="alert">{error}</p>}
  </div>;
}
