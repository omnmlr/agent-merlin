import { useEffect,useRef } from 'react';
import { Icon } from './icons';
export function Modal({title,onClose,children,className}:{title:string;onClose:()=>void;children:React.ReactNode;className?:string}){
  const dialog=useRef<HTMLDivElement>(null);
  const currentClose=useRef(onClose);currentClose.current=onClose;
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const first=dialog.current?.querySelector<HTMLElement>('input,button,textarea,select,summary,a[href],audio[controls],[tabindex="0"]');
    first?.focus();
    const handler=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.preventDefault();currentClose.current();}
      if(e.key==='Tab'){
        const focusables=[...(dialog.current?.querySelectorAll<HTMLElement>('input:not([disabled]),button:not([disabled]),textarea:not([disabled]),select:not([disabled]),summary,a[href],audio[controls],[tabindex="0"]')??[])].filter(el=>el.getClientRects().length>0);
        if(!focusables.length)return;
        const first=focusables[0],last=focusables.at(-1);
        if(!dialog.current?.contains(document.activeElement)){e.preventDefault();(e.shiftKey?last:first)?.focus();return;}
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      }
    };
    document.addEventListener('keydown',handler);
    return()=>{document.removeEventListener('keydown',handler);previous?.focus();};
  },[]);
  return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div className={'modal'+(className?' '+className:'')} role="dialog" aria-modal="true" aria-label={title} ref={dialog}><header><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><Icon name="close"/></button></header>{children}</div></div>;
}
