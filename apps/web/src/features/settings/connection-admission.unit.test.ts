import {describe,expect,it} from 'vitest';
import {connectionAdmission} from './connection-admission';

const context={ready:true,epoch:1,target:{mode:'device_sessions' as const,apiBase:'https://example.test',protocol:'v1'}};
const base={
  context,ready:true,generation:3,revision:4,checking:false,needsReauth:false,
  evidence:{context,generation:3,revision:4,status:{state:'connected'}},
  capabilitiesRevision:4,capabilities:[{name:'list_notebooks',support:'available'}],
};
const evaluate=(overrides:Partial<typeof base>={})=>connectionAdmission({...base,...overrides});

describe('connection admission',()=>{
  it('permits exactly the currently verified available capability',()=>{
    const value=evaluate();
    expect(value.proof).toBe(true);
    expect(value.available('list_notebooks')).toBe(true);
    expect(value.available('create_notebook')).toBe(false);
    expect(evaluate({capabilities:[...base.capabilities,...base.capabilities]}).available('list_notebooks')).toBe(false);
    expect(evaluate({capabilities:[{name:'list_notebooks',support:'unverified'}]}).available('list_notebooks')).toBe(false);
    expect(evaluate({capabilitiesRevision:3}).available('list_notebooks')).toBe(false);
  });

  it('does not rely on old verification evidence after target, generation, or readiness changes',()=>{
    for(const overrides of [
      {context:{...context,epoch:2}}, {generation:4}, {revision:5}, {ready:false},
      {checking:true}, {needsReauth:true}, {evidence:{...base.evidence,status:{state:'disconnected'}}},
    ]) {
      const value=evaluate(overrides);
      expect(value.proof).toBe(false);
      expect(value.available('list_notebooks')).toBe(false);
    }
    expect(connectionAdmission({...base,evidence:null,capabilities:undefined}).available('list_notebooks')).toBe(false);
  });
});
