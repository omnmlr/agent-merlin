import { constants,closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync } from 'node:fs';
import { join } from 'node:path';
import { CoreError,fail } from './errors.ts';
import { MANAGED_PREVIEW_ENTRYPOINT,MANAGED_PREVIEW_HTML_MAX_BYTES } from './preview-contract.ts';

/** Read only the fixed output of the trusted synthetic worker, after its
 * completed turn is confirmed. Nothing here accepts a caller-supplied path. */
export function readExpectedFixturePreview(workspaceRoot:string):Buffer{
  const target=join(workspaceRoot,MANAGED_PREVIEW_ENTRYPOINT);
  let fd:number|undefined;
  try{
    if(realpathSync(workspaceRoot)!==workspaceRoot||!lstatSync(workspaceRoot).isDirectory()||realpathSync(target)!==target)
      fail(409,'preview_output_unsafe','Expected preview output is not a canonical workspace file');
    const before=lstatSync(target);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>MANAGED_PREVIEW_HTML_MAX_BYTES)
      fail(409,'preview_output_unsafe','Expected preview output is not a bounded ordinary file');
    fd=openSync(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const start=fstatSync(fd);
    if(!start.isFile()||start.nlink!==1||start.dev!==before.dev||start.ino!==before.ino||start.size!==before.size||start.mtimeMs!==before.mtimeMs||start.ctimeMs!==before.ctimeMs)
      fail(409,'preview_output_changed','Expected preview output changed during capture');
    const bytes=Buffer.alloc(start.size);let offset=0;
    while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)fail(409,'preview_output_changed','Expected preview output changed during capture');offset+=n;}
    const extra=Buffer.alloc(1),end=fstatSync(fd);
    if(readSync(fd,extra,0,1,offset)||end.size!==start.size||end.nlink!==1||end.mtimeMs!==start.mtimeMs||end.ctimeMs!==start.ctimeMs||realpathSync(target)!==target)
      fail(409,'preview_output_changed','Expected preview output changed during capture');
    const pathAfter=lstatSync(target);
    if(pathAfter.dev!==start.dev||pathAfter.ino!==start.ino||pathAfter.size!==start.size||pathAfter.mtimeMs!==start.mtimeMs||pathAfter.ctimeMs!==start.ctimeMs)
      fail(409,'preview_output_changed','Expected preview output changed during capture');
    try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail(409,'preview_output_unsafe','Expected preview output must be valid UTF-8 HTML');}
    return bytes;
  }catch(error){if(error instanceof CoreError)throw error;return fail(409,'preview_output_missing','Expected preview.html output is unavailable or unsafe');}
  finally{if(fd!==undefined)closeSync(fd);}
}
