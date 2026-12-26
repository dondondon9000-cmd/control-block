import test from 'node:test';
import assert from 'node:assert/strict';
import {createControlActionHandler,CONTROL_ACTION_PATH} from '../lib/hqControlAction.mjs';
const key='a'.repeat(64),origin='https://control-block.vercel.app';
const req=(body,opts={})=>new Request(origin+CONTROL_ACTION_PATH+(opts.search||''),{method:opts.method||'POST',headers:{authorization:opts.auth??'Bearer '+key,'x-hq-private-view':opts.marker??'1','content-type':opts.type??'application/json'},...(opts.method==='GET'?{}:{body:JSON.stringify(body)})});
const start=1_800_000_000_000;
function fixture(opts={}){
 let profile={revision:'12',growth_plan:'["Walk after lunch","Review weekly priorities"]'},time=start;const calls=[];
 const sql=async(strings,...values)=>{
  const q=strings.join('?').replace(/\s+/g,' ').trim();calls.push({q,values});
  assert.doesNotMatch(q,/SELECT \*|messages|conversations|reflections|future_vision|obstacles|plan_gap_notes|CREATE |DELETE |ALTER /i);
  if(q.startsWith('SELECT xmin::text')){
   assert.match(q,/WHERE id = 1 AND onboarded_at IS NOT NULL LIMIT 1/);
   if(opts.failRead&&calls.length>opts.failRead)throw Error('PRIVATE-DATABASE-ERROR');
   if(opts.delayRead&&calls.length===2)time+=opts.delayRead;
   return opts.absent?[]:[{...profile}];
  }
  assert.match(q,/^UPDATE profile SET growth_plan = \? WHERE id = 1 AND onboarded_at IS NOT NULL AND xmin::text = \? AND growth_plan IS NOT DISTINCT FROM \? AND clock_timestamp\(\) < to_timestamp\(\?::double precision \/ 1000\.0\) RETURNING xmin::text AS revision, growth_plan$/);
  assert.equal(values[3],start+120000);
  if(opts.delayUpdate)time+=opts.delayUpdate;
  if(time>=values[3])return [];
  if(opts.race){profile={...profile,revision:'13'};return [];}
  if(values[1]!==profile.revision||values[2]!==profile.growth_plan)return [];
  profile={revision:String(Number(profile.revision)+1),growth_plan:values[0]};
  if(opts.failUpdate)throw Error('PRIVATE-DATABASE-ERROR');
  return [{...profile}];
 };
 return {calls,handler:createControlActionHandler({sql,key,clock:()=>time,newCode:()=> '12ab34cd56'}),advance:n=>time+=n,profile:()=>profile,set:r=>{profile={...profile,...r}}};
}
const append={operation:'preview',action:'append_plan_step',text:'Write one sentence of gratitude'};
const replace={operation:'preview',action:'replace_plan_step',stepIndex:2,text:'Review priorities Sunday'};
async function request(f,body,opts){const r=await f.handler(req(body,opts));assert.equal(r.headers.get('cache-control'),'private, no-store');return {status:r.status,body:await r.json()}};
const confirm=p=>({operation:'confirm',ticket:p.ticket,confirmation:p.confirmation});
test('action auth and exact JSON shape prevents unauthorized reads, writes, generic SQL or profile resets',async()=>{
 const f=fixture();for(const [body,opts,status] of [[append,{auth:'Bearer '+'b'.repeat(64)},401],[append,{marker:'0'},403],[append,{method:'GET'},405],[append,{search:'?force=1'},400],[append,{type:'text/plain'},415],[{operation:'reset_profile'},{},400],[{operation:'preview',action:'delete_step',stepIndex:1},{},400],[{...append,force:true},{},400],[{...append,text:'sk-fakecredential123456'},{},400],[{...append,text:'  not exact  '},{},400]])assert.equal((await request(f,body,opts)).status,status);
 assert.equal(f.calls.length,0);const health=await request(f,{operation:'status'});assert.equal(health.body.state,'ready');assert.equal(f.calls.length,0);
});
test('append preview only shows target and counts; exact confirmed write changes only growth plan and reads result',async()=>{
 const f=fixture(),p=(await request(f,append)).body;assert.equal(p.state,'preview');assert.equal(p.before,null);assert.equal(p.after,append.text);assert.equal(p.stepIndex,3);assert.equal(p.stepCountBefore,2);assert.equal(p.stepCountAfter,3);assert.equal(p.writes,false);
 assert.doesNotMatch(JSON.stringify(p),/Walk after lunch|Review weekly priorities|PRIVATE/);assert.equal(f.calls.length,1);assert.equal(JSON.parse(f.profile().growth_plan).length,2);
 const wrong=await request(f,{...confirm(p),confirmation:'yes'});assert.equal(wrong.status,409);assert.equal(f.calls.length,1);
 const r=await request(f,confirm(p));assert.equal(r.status,200);assert.equal(r.body.verified,true);assert.equal(r.body.after,append.text);assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,1);
 assert.deepEqual(JSON.parse(f.profile().growth_plan),['Walk after lunch','Review weekly priorities',append.text]);assert.doesNotMatch(JSON.stringify(r.body),/Walk after lunch|Review weekly priorities/);
 const replay=await request(f,confirm(p));assert.equal(replay.status,409);assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,1);
});
test('replace preview gives exact old and new step only, preserves other step and order',async()=>{
 const f=fixture(),p=(await request(f,replace)).body;assert.equal(p.before,'Review weekly priorities');assert.equal(p.after,replace.text);assert.equal(p.stepCountBefore,p.stepCountAfter);assert.doesNotMatch(JSON.stringify(p),/Walk after lunch/);
 assert.equal((await request(f,confirm(p))).body.verified,true);
 assert.deepEqual(JSON.parse(f.profile().growth_plan),['Walk after lunch',replace.text]);
});
test('tampered or expired receipt, absent/duplicate/out-of-range/no-op step, malformed stored plan fail closed',async()=>{
 const f=fixture(),p=(await request(f,append)).body;
 const parts=p.ticket.split('.');parts[0]=Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(parts[0],'base64url').toString()),text:'tampered'})).toString('base64url');
 assert.equal((await request(f,{...confirm(p),ticket:parts.join('.')})).status,409);
 f.advance(120000);assert.equal((await request(f,confirm(p))).status,409);assert.equal(f.calls.length,1);
 for(const body of [{...replace,stepIndex:3},{...replace,text:'Review weekly priorities'},{...append,text:'walk after lunch'}])assert.equal((await request(f,body)).status,409);
 f.set({growth_plan:'not a valid list'});assert.equal((await request(f,append)).status,503);
 assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,0);
 const absent=fixture({absent:true});assert.equal((await request(absent,append)).status,503);
});
test('revision invalidates preview on unrelated profile edit or race, never overwrites another change',async()=>{
 const f=fixture(),p=(await request(f,append)).body;f.set({revision:'13'});const stale=await request(f,confirm(p));assert.equal(stale.body.state,'stale');assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,0);
 const other=fixture({race:true}),q=(await request(other,append)).body;assert.equal((await request(other,confirm(q))).body.state,'stale');assert.equal(JSON.parse(other.profile().growth_plan).length,2);
});
test('uncertain update and failed independent readback do not claim success or leak database error',async()=>{
 for(const opts of [{failUpdate:true},{failRead:3}]){
  const f=fixture(opts),p=(await request(f,append)).body,r=await request(f,confirm(p));assert.equal(r.status,503);assert.equal(r.body.state,'uncertain');assert.match(r.body.error,/Do not retry automatically/);assert.doesNotMatch(JSON.stringify(r.body),/PRIVATE-DATABASE-ERROR/);
 }
});

test('confirmation retires if ticket expires during the saved-plan read',async()=>{
 const f=fixture({delayRead:2}),p=(await request(f,append)).body;f.advance(119999);
 const r=await request(f,confirm(p));assert.equal(r.status,409);assert.equal(r.body.state,'stale');
 assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,0);
 assert.equal(JSON.parse(f.profile().growth_plan).length,2);
});
test('DB clock predicate refuses expired confirmation if delayed before execution',async()=>{
 const f=fixture({delayUpdate:2}),p=(await request(f,append)).body;f.advance(119999);
 const r=await request(f,confirm(p));assert.equal(r.status,409);assert.equal(r.body.state,'stale');
 assert.equal(f.calls.filter(x=>x.q.startsWith('UPDATE')).length,1);
 assert.equal(JSON.parse(f.profile().growth_plan).length,2);
});
