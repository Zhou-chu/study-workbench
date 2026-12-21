import {canDispatch,type DispatchContext} from '@study/web-transport';

type Verification=Readonly<{
  context:DispatchContext; generation:number; revision:number; status:{state:string}|null;
}>;
type Capability=Readonly<{name:string;support:string}>;
type Admission=Readonly<{
  context:DispatchContext|null; ready:boolean; generation:number;
  revision:number|undefined; checking:boolean|undefined; needsReauth:boolean|undefined; evidence:Verification|null|undefined;
  capabilitiesRevision:number|undefined; capabilities:readonly Capability[]|undefined;
}>;

/** Listing and creating require evidence from the current connection, not cached metadata. */
export function connectionAdmission(input:Admission){
  const {context,ready,generation,revision,checking,needsReauth,evidence,capabilitiesRevision,capabilities}=input;
  const proof=!!evidence&&ready&&evidence.status?.state==='connected'&&evidence.revision===revision&&
    evidence.generation===generation&&canDispatch(evidence.context,context)&&!needsReauth&&!checking;
  return {proof,available(name:string){
    if(!proof||capabilitiesRevision!==revision||!capabilities)return false;
    const matches=capabilities.filter(capability=>capability.name===name);
    return matches.length===1&&matches[0]?.support==='available';
  }};
}
