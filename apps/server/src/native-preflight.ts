import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { diagnoseNativeHost } from './native-host.ts';

// CLI is dry-run only. Never execute a module path from JSON or environment.
// Stages are fixed literals, not messages extracted from errors or input data.
type CliDiagnostic='invalid_arguments'|'descriptor_path_invalid'|'descriptor_file_invalid'|'descriptor_json_invalid';
class DescriptorError extends Error {
  readonly diagnostic:CliDiagnostic;
  constructor(diagnostic:CliDiagnostic){super(diagnostic);this.diagnostic=diagnostic;}
}
function descriptor(path:string) {
  try {
    if(!isAbsolute(path)||realpathSync(path)!==path)throw Error('invalid_path');
  }catch{throw new DescriptorError('descriptor_path_invalid');}
  let data:Buffer;
  let size:number;
  try{
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const file=fstatSync(fd);
      if(!file.isFile()||file.nlink!==1||file.uid!==process.getuid?.()||file.mode&0o077||
        file.size<2||file.size>16384)throw Error('invalid_file');
      size=file.size;
      data=Buffer.alloc(16385);
      if(readSync(fd,data,0,data.length,0)!==size)throw Error('invalid_file');
    }finally{closeSync(fd);}
  }catch{throw new DescriptorError('descriptor_file_invalid');}
  try{return JSON.parse(data.subarray(0,size).toString());}
  catch{throw new DescriptorError('descriptor_json_invalid');}
}

const args=process.argv.slice(2);
const explain=args[0]==='--explain';
if(explain)args.shift();
try{
  if(args.length>1)throw new DescriptorError('invalid_arguments');
  const {result,diagnostic}=diagnoseNativeHost(args.length?descriptor(args[0]!):undefined);
  console.log(JSON.stringify(explain?{...result,diagnostic}:result));
  if(result.status==='unavailable'&&result.reason!=='disabled')process.exitCode=1;
}catch(error){
  const result={status:'unavailable',reason:'configuration',inference:'NOT RUN'};
  const diagnostic=error instanceof DescriptorError?error.diagnostic:'invalid_plan';
  console.log(JSON.stringify(explain?{...result,diagnostic}:result));
  process.exitCode=1;
}
