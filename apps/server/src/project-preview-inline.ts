import { createHash } from 'node:crypto';
import type { Asset } from '@merlin/evidence-runtime';

/** Deliberately restricted packager for an exact operator-reviewed classic
 * HTML/CSS/JS/image build. This is NOT an HTML sanitizer or a generic third-party
 * site importer. Opaque sandboxed iframes cannot use owner cookies for their
 * subresources, so the single reviewed entry must be self contained. */
export function inlineReviewedSite(entry:string,assets:readonly Asset[],bridge:string):Buffer{
  const files=new Map(assets.map(f=>[f.path,Buffer.from(f.bytes)]));
  const text=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n');
  const need=(path:string)=>{const bytes=files.get(path);if(!bytes)throw Error('Missing exact approved local asset');return bytes;};
  const pathFor=(from:string,ref:string)=>{
    if(!ref||/^[a-z][a-z0-9+.-]*:|^\/\/|[?&#\\%]/i.test(ref)||ref.split('/').some(p=>p==='..'))throw Error('Unsupported reviewed local resource reference');
    const url=new URL(ref,'https://merlin.invalid'+from);
    if(url.origin!=='https://merlin.invalid')throw Error('Only reviewed local resources can be inlined');
    return url.pathname;
  };
  const mime:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',ico:'image/x-icon'};
  const image=(from:string,ref:string)=>{
    const path=pathFor(from,ref),extension=path.split('.').at(-1)?.toLowerCase()??'';
    if(!mime[extension])throw Error('Reviewed inlined asset is not an allowed image');
    return 'data:'+mime[extension]+';base64,'+need(path).toString('base64');
  };
  const css=(value:string,from:string)=>{
    if(/<\/style|@import/i.test(value))throw Error('Unsupported reviewed stylesheet construct');
    return value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,(_all,double,single,bare)=>{
      const ref=String(double??single??bare).trim();
      if(/^data:image\/(?:png|jpeg|webp|gif|svg\+xml|x-icon);base64,[a-z0-9+/=]+$/i.test(ref))return 'url("'+ref+'")';
      return 'url("'+image(from,ref)+'")';
    });
  };
  const attr=(tag:string,key:string)=>{
    const matches=[...tag.matchAll(new RegExp('\\s'+key+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')','gi'))];
    if(matches.length>1)throw Error('Duplicate reviewed resource attribute');
    return matches.length?matches[0]![1]??matches[0]![2]:undefined;
  };
  let html=text(need(entry));
  if((html.match(/<\/body\s*>/gi)??[]).length!==1||/<base\b|<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i.test(html))
    throw Error('Unsupported reviewed document structure');
  // Add a head to simple reviewed local examples, not arbitrary markup.
  if(!/<head\b[^>]*>/i.test(html)){
    const start=html.match(/<html\b[^>]*>/i);
    if(!start)throw Error('Reviewed site must have an HTML root');
    html=html.replace(start[0],start[0]+'<head></head>');
  }
  html=html.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi,(_tag,body)=>'<style>'+css(body,entry)+'</style>');
  html=html.replace(/<link\b[^>]*>/gi,tag=>{
    const rel=attr(tag,'rel')?.toLowerCase();
    if(rel!=='stylesheet')return tag;
    const href=attr(tag,'href');if(!href)throw Error('Reviewed stylesheet requires a quoted approved local path');
    const path=pathFor(entry,href);
    return '<style>'+css(text(need(path)),path)+'</style>';
  });
  const scriptTexts:string[]=[];
  const bodyIndex=html.search(/<body\b/i);
  html=html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,(tag,_attrs,body,offset)=>{
    const open=tag.slice(0,tag.indexOf('>')+1),src=attr(open,'src'),type=attr(open,'type')?.toLowerCase();
    if(type&&type!=='text/javascript'&&type!=='application/javascript'||/\sasync(?:\s|=|>)/i.test(open))throw Error('Reviewed source uses non-classic or async script');
    let script=body;
    if(src!==undefined){
      if(body.trim()||offset<bodyIndex)throw Error('Only reviewed body-end classic scripts can be folded inline');
      script=text(need(pathFor(entry,src)));
    }else if(/\ssrc\s*=/i.test(open))throw Error('Unquoted reviewed script path');
    if(/<\/script/i.test(script))throw Error('Unsafe script-closing sequence in reviewed build');
    scriptTexts.push(script);return '<script>'+script+'</script>';
  });
  // Known reviewed images and posters, including stylesheet references.
  html=html.replace(/<(?:img|video|link)\b[^>]*>/gi,tag=>{
    if(/\ssrcset\s*=/i.test(tag))throw Error('Reviewed responsive srcset requires an explicit self-contained build');
    for(const key of ['src','poster','href']){
      const ref=attr(tag,key);
      if(!ref)continue;
      if(/^data:image\//i.test(ref)||!(/\.(?:png|jpe?g|webp|gif|svg|ico)$/i.test(ref)))continue;
      const encoded=image(entry,ref);
      tag=tag.replace(new RegExp('(\\s'+key+'\\s*=\\s*)(?:"[^"]*"|\'[^\']*\')','i'),'$1"'+encoded+'"');
    }
    return tag;
  });
  if(/<\/script/i.test(bridge))throw Error('Invalid fixed inspection script');
  scriptTexts.push(bridge);
  html=html.replace(/<\/body\s*>/i,'<!-- merlin-point-bridge.js --><script>'+bridge+'</script></body>');
  const hashes=scriptTexts.map(s=>"'sha256-"+createHash('sha256').update(s,'utf8').digest('base64')+"'");
  // Intersects the existing restrictive HTTP CSP; does not grant a new
  // source/origin. Inline scripts must match the exact reviewed derivative.
  const meta='default-src \'none\'; script-src '+hashes.join(' ')+'; style-src \'unsafe-inline\'; img-src data:; font-src \'none\'; media-src \'none\'; connect-src \'none\'; worker-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'';
  html=html.replace(/<head\b[^>]*>/i,tag=>tag+'<meta http-equiv="Content-Security-Policy" content="'+meta+'">');
  const derived=Buffer.from(html,'utf8');
  if(derived.byteLength>8*1024*1024)throw Error('Reviewed self-contained derivative exceeds preview limit');
  return derived;
}
