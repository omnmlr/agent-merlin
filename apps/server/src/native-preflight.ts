import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { preflightNativeHost } from './native-host.ts';

// CLI is dry-run only. Never execute a module path from JSON or environment.
function descriptor(path:string) {
  if(!isAbsolute(path)||realpathSync(path)!==path)throw Error('invalid_path');
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const file=fstatSync(fd);
    if(!file.isFile()||file.nlink!==1||file.uid!==process.getuid?.()||file.mode&0o077||
      file.size<2||file.size>16384)throw Error('invalid_file');
    const data=Buffer.alloc(16385);
    if(readSync(fd,data,0,data.length,0)!==file.size)throw Error('invalid_file');
    return JSON.parse(data.subarray(0,file.size).toString());
  }finally{closeSync(fd);}
}

try{
  const args=process.argv.slice(2);
  if(args.length>1)throw Error('invalid_arguments');
  const result=preflightNativeHost(args.length?descriptor(args[0]!):undefined);
  console.log(JSON.stringify(result));
  if(result.status==='unavailable'&&result.reason!=='disabled')process.exitCode=1;
}catch{
  console.log(JSON.stringify({status:'unavailable',reason:'configuration',inference:'NOT RUN'}));
  process.exitCode=1;
}
