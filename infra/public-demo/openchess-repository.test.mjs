import {test} from 'node:test';
import {strict as a} from 'node:assert';
import {requestsOpenChess,createOpenChessReader} from './openchess-repository.mjs';
const sha='a'.repeat(40);
test('explicit commands only, including common spoken spelling',()=>{
 for(const phrase of ['Open OpenChess','Please pull up Open Chess from my repo','show me OpenChess','Could you bring up Open-Chess?','Open Chess','Please pull up open chest.'])a.equal(requestsOpenChess(phrase),true,phrase);
 for(const phrase of ['What is OpenChess?','Do not open OpenChess','How do I open Open Chess?','Open my private repo','Show Padi'])a.equal(requestsOpenChess(phrase),false,phrase);
});
test('read exact public commit, no credentials or arbitrary user URL, cache verified public source',async()=>{
 const calls=[];const reader=createOpenChessReader({request:async(url,options)=>{calls.push(url);a.equal(options.redirect,'error');a.equal(options.headers.Authorization,undefined);return new Response(url.includes('/commits/')?JSON.stringify({sha}):'# Real source');}});
 const v=await reader();a.deepEqual(v,{kind:'open-public-repository',repository:'omnmlr/open-chess',commit:sha,readme:'# Real source',freshness:'live'});
 a.deepEqual(await reader(),v);a.deepEqual(calls,['https://api.github.com/repos/omnmlr/open-chess/commits/main','https://raw.githubusercontent.com/omnmlr/open-chess/'+sha+'/README.md']);
});
test('honest commit-pinned snapshot on unavailable GitHub',async()=>{
 const source={repository:'omnmlr/open-chess',commit:sha,readme:'Pinned source'};
 const reader=createOpenChessReader({request:async()=>{throw Error('offline');},snapshotSource:source});
 a.deepEqual(await reader(),{kind:'open-public-repository',...source,freshness:'snapshot'});
});
