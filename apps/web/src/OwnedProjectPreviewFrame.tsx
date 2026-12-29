import {useEffect,useRef,useState} from 'react';
import {parsePointHint,type OwnedPreviewAccess,type OwnedProjectPreviewClient,type VerifiedProjectFocus,type PrivateProjectFocus} from './owned-project-client';
import {Icon} from './icons';

type Props={client:OwnedProjectPreviewClient;projectId:string;projectRevision:number;valid:()=>boolean;onClose:()=>void;onBridgeAvailable:(available:boolean)=>void;onPrivateFocus:(focus:PrivateProjectFocus|null)=>void;highlightFocus?:PrivateProjectFocus|null};
type Result={key:string;access?:OwnedPreviewAccess;error?:string};
/** Access for an exact reviewed owner-local app. The iframe stays opaque;
 * it supports actual HTML/CSS and explicitly reviewed local scripts, never
 * a pasted external URL, cross-origin DOM or arbitrary provider access. */
export function OwnedProjectPreviewFrame(props:Props){
  const latest=useRef(props);latest.current=props;
  const [result,setResult]=useState<Result|null>(null),[retry,setRetry]=useState(0),[closingChanged,setClosingChanged]=useState(false);
  const loadedNonce=useRef<string|null>(null),loadSeen=useRef(false);
  const [focused,setFocused]=useState<VerifiedProjectFocus|null>(null),[checking,setChecking]=useState(false),[focusError,setFocusError]=useState(false);
  const frame=useRef<HTMLIFrameElement>(null),focusRequest=useRef<AbortController|null>(null),seen=useRef(new Set<string>());
  const focusExpiry=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),invalidatePending=useRef<Promise<void>>(Promise.resolve());
  const cancelFocus=()=>{focusRequest.current?.abort();focusRequest.current=null;if(focusExpiry.current)clearTimeout(focusExpiry.current);latest.current.onPrivateFocus(null);setFocused(null);setChecking(false);setFocusError(false);};
  const key=props.projectId+':'+props.projectRevision;
  useEffect(()=>{
    let active=true;let timer:ReturnType<typeof setTimeout>|undefined;const controller=new AbortController();
    setResult(null);setClosingChanged(false);cancelFocus();seen.current.clear();loadSeen.current=false;loadedNonce.current=null;
    props.client.open(props.projectId,controller.signal).then(access=>{
      if(!active||!latest.current.valid())return;
      setResult({key,access});
      timer=setTimeout(()=>{if(active&&latest.current.valid()){cancelFocus();setResult({key,error:'Project preview expired'});}},Math.max(0,access.expiresAt-Date.now()));
    }).catch(()=>{if(active&&latest.current.valid())setResult({key,error:'Project preview unavailable'});});
    return()=>{active=false;controller.abort();focusRequest.current?.abort();focusRequest.current=null;loadedNonce.current=null;latest.current.onPrivateFocus(null);if(focusExpiry.current)clearTimeout(focusExpiry.current);if(timer)clearTimeout(timer);};
  },[props.client,key,retry]);
  const current=result?.key===key?result:null;
  const access=current?.access;
  const invalidate=()=>{
    cancelFocus();if(access?.pointBridge&&props.valid())invalidatePending.current=invalidatePending.current.then(()=>props.client.invalidate(access)).catch(()=>{/* handle is cleared locally and server expires it */});
  };
  useEffect(()=>{latest.current.onBridgeAvailable(!!access?.pointBridge);return()=>latest.current.onBridgeAvailable(false);},[access]);
  const arm=()=>{
    if(!access?.pointBridge||!props.valid()||Date.now()>=access.expiresAt)return;
    loadedNonce.current=access.pointBridge.nonce;
    frame.current?.contentWindow?.postMessage({type:'merlin.preview.point/v1/arm',nonce:access.pointBridge.nonce,manifestSha:access.pin.sha256,revision:access.pin.revision},'*');
  };
  const loaded=()=>{
    if(!access||!props.valid())return;
    if(!loadSeen.current){loadSeen.current=true;cancelFocus();arm();return;}
    // A later frame navigation is not the reviewed initial entry. Remove it,
    // revoke the current ticket, and require explicit reopen before arming.
    loadedNonce.current=null;cancelFocus();setClosingChanged(true);setResult({key,error:'Project preview changed'});
    void props.client.close(props.projectId).catch(()=>{/* short expiry remains enforced by host */}).finally(()=>setClosingChanged(false));
  };
  useEffect(()=>{
    if(!access?.pointBridge)return;
    const listen=(event:MessageEvent)=>{
      if(event.source!==frame.current?.contentWindow||event.origin!=='null'||loadedNonce.current!==access.pointBridge?.nonce||!latest.current.valid()||Date.now()>=access.expiresAt)return;
      const raw=event.data;
      if(raw?.type==='merlin.preview.point/v1/invalidate'&&raw.nonce===access.pointBridge?.nonce&&raw.manifestSha===access.pin.sha256&&raw.revision===access.pin.revision){invalidate();return;}
      if(raw?.type!=='merlin.preview.point/v1/hint'||raw.nonce!==access.pointBridge?.nonce||raw.manifestSha!==access.pin.sha256||raw.revision!==access.pin.revision)return;
      const hint=parsePointHint(raw,access);const el=frame.current;
      if(!hint||!el||Math.abs(el.clientWidth-hint.viewport.width)>1||Math.abs(el.clientHeight-hint.viewport.height)>1){invalidate();setFocusError(true);return;}
      if(seen.current.has(hint.requestId)||seen.current.size>=64)return;
      // The sandbox's semantic hint is not an authority. Require the private
      // owner-authenticated host's independent replay of this exact viewport.
      seen.current.add(hint.requestId);cancelFocus();setChecking(true);
      const controller=new AbortController();focusRequest.current=controller;
      invalidatePending.current.then(()=>{if(controller.signal.aborted||!latest.current.valid())throw Error('Scope changed');return props.client.focus(access,hint,controller.signal);}).then(receipt=>{
        if(!controller.signal.aborted&&focusRequest.current===controller&&latest.current.valid()&&Date.now()<access.expiresAt){setFocused(receipt);latest.current.onPrivateFocus(receipt.privateFocus);focusExpiry.current=setTimeout(()=>{cancelFocus();},25000);}
      }).catch(()=>{if(!controller.signal.aborted&&focusRequest.current===controller&&latest.current.valid())setFocusError(true);})
       .finally(()=>{if(focusRequest.current===controller){focusRequest.current=null;setChecking(false);}});
    };
    window.addEventListener('message',listen);
    return()=>{window.removeEventListener('message',listen);focusRequest.current?.abort();focusRequest.current=null;};
  },[access,props.client]);
  if(!props.valid())return null;
  const mark=props.highlightFocus&&focused&&props.highlightFocus.token===focused.privateFocus.token&&props.highlightFocus.requestId===focused.privateFocus.requestId&&props.highlightFocus.manifestSha===focused.privateFocus.manifestSha?focused.rect:null;
  const viewport=frame.current;
  const highlight=mark&&viewport?{left:Math.max(0,mark.x),top:Math.max(0,mark.y),width:Math.max(0,Math.min(viewport.clientWidth,mark.x+mark.width)-Math.max(0,mark.x)),height:Math.max(0,Math.min(viewport.clientHeight,mark.y+mark.height)-Math.max(0,mark.y))}:null;
  return <section className="owned-project-preview" aria-label="Approved project preview">
    {current?.access?<iframe ref={frame} onLoad={loaded} key={current.access.pin.sha256+':'+retry} title="Owned project preview" src={current.access.uri} sandbox={current.access.scriptMode==='trusted-fixture'?'allow-scripts':''} referrerPolicy="no-referrer" className="owned-preview-frame"/>:
      <div className="owned-preview-state" role="status">
        <span>{current?.error??'Opening project…'}</span>{current?.error&&<button type="button" className="text-button" disabled={closingChanged} onClick={()=>setRetry(n=>n+1)}>{closingChanged?'Closing…':'Reopen'}</button>}
      </div>}
    {highlight&&highlight.width>0&&highlight.height>0&&<div role="status" aria-label={"Highlighted "+focused?.label} data-testid="confirmed-project-highlight" style={{position:"absolute",pointerEvents:"none",border:"2px solid #75cfff",borderRadius:8,boxShadow:"0 0 0 2px #101e2bbb,inset 0 0 22px #45bfff30,0 0 24px #45bfff70",zIndex:2,...highlight}}/>}
    {(checking||focusError||focused)&&<div className="owned-focus-chip" role="status" aria-label={focused?'Verified project focus (read-only evidence)':'Project focus'}>
      <span>{checking?'Checking focus…':focusError?'Couldn’t confirm that target':focused?.label}</span><button type="button" className="icon-button" aria-label="Clear project focus" onClick={invalidate}><Icon name="close" size={13}/></button>
    </div>}
    <button type="button" className="icon-button close-owned-preview" aria-label="Close project preview" title="Close project preview" onClick={props.onClose}><Icon name="close" size={15}/></button>
  </section>;
}
