import path from 'node:path';
import {copyFile,cp,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {beginBuild,rebuildPackages,runNode,ROOT,verifyArtifact,canonical} from '../../../scripts/v1/spa-artifact-common.mjs';
// Compile the single authored runtime, then assemble a local ESM closure.
export async function emitBffRuntime(app,candidate){
 const emitted=await mkdtemp(path.join(app,'build','compile-'));
 try{
  runNode([path.join(ROOT,'node_modules/typescript/bin/tsc'),'--project','tsconfig.build.json','--outDir',emitted,'--sourceMap','false','--declaration','false'],app);
  const entry=path.join(emitted,'apps/bff/src/session-store.js');
  if((await readFile(entry,'utf8')).trim()!=="export * from '../../../packages/session-core/src/index.js';")throw Error('Unexpected compiled session entry');
  await writeFile(entry,"export * from './session-core.js';\n");
  const appOutput=path.join(emitted,'apps/bff/src');
  const policyEntry=path.join(appOutput,'policy.js');
  const original=await readFile(policyEntry,'utf8');
  const policyImport="'../../../packages/session-core/src/proxy-route-policy.js'";
  if(original.split(policyImport).length!==3)throw Error('Unexpected compiled browser policy entry');
  await writeFile(policyEntry,original.replaceAll(policyImport,"'./proxy-route-policy.js'"));
  for(const name of await readdir(appOutput)){
   await cp(path.join(appOutput,name),path.join(candidate,name),{recursive:true,errorOnExist:true,force:false});
  }
  await copyFile(path.join(emitted,'packages/session-core/src/index.js'),path.join(candidate,'session-core.js'),constants.COPYFILE_EXCL);
  await copyFile(path.join(emitted,'packages/session-core/src/proxy-route-policy.js'),path.join(candidate,'proxy-route-policy.js'),constants.COPYFILE_EXCL);
 }finally{await rm(emitted,{recursive:true,force:true});}
}
export async function buildBff(slot){
 const build=await beginBuild('bff',slot);
 await rebuildPackages('bff');
 await emitBffRuntime(build.app,build.candidate);
 await writeFile(path.join(build.candidate,'package.json'),canonical({type:'module',private:true})+'\n',{flag:'wx'});
 return build.finish();
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [mode,target]=process.argv.slice(2);
 if(mode==='--verify')await verifyArtifact(path.resolve(target),{kind:'bff',contract:path.join(ROOT,'contracts/v1/openapi.json'),source:true});
 else if(mode===undefined||mode==='--build')await buildBff(target);
 else throw Error('Usage: --build [slot] | --verify dist');
 console.log('BFF source/artifact file gate PASS; listener/runtime NOT_RUN');
}
