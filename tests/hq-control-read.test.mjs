import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createControlReadHandler,parseControlRequest,CONTROL_READ_PATH} from '../lib/hqControlRead.mjs';

const key='4'.repeat(64), date='2026-12-25T01:00:00.000Z';
const url='https://private.control.example'+CONTROL_READ_PATH;
const headers={authorization:'Bearer '+key,'x-hq-private-view':'1'};
const range='&from=2026-12-01&to=2026-12-24';
const make=(query='',over={})=>new Request(url+(query?'?'+query:''),{headers,...over});
function getFixture(fixtures=[]){
 const calls=[];
 const sql=async(strings,...params)=>{
  const query=strings.reduce((q,s,i)=>q+(i?'$'+i:'')+s,'').trim().replace(/\s+/g,' ');
  calls.push({query,params});
  assert.match(query,/^SELECT /i);
  assert.doesNotMatch(query,/SELECT \*|INSERT|UPDATE|DELETE|ALTER TABLE|CREATE TABLE|DROP TABLE|TRUNCATE/i);
  if(/FROM messages/i.test(query)){
   const fields=query.split(/ FROM messages /i)[0];
   assert.doesNotMatch(fields,/\bcontent\b|\btitle\b|\bconversation_id\b(?!\)\:\:text)/i); // ID used only in COUNT(DISTINCT ...).
   assert.match(query,/role = 'user'/);
   assert.deepEqual(params,['2026-12-01T00:00:00.000Z','2026-12-25T00:00:00.000Z']);
  }
  if(!fixtures.length)throw Error('Unexpected fixture query');
  const next=fixtures.shift();
  if(next instanceof Error)throw next;
  return typeof next==='function'?next(query,params):next;
 };
 return {calls,handler:createControlReadHandler({sql,key:()=>key,now:()=>new Date(date)})};
}
async function result(f,query,expect=200,opts={}){
 const r=await f.handler(make(query,opts));assert.equal(r.status,expect);
 assert.equal(r.headers.get('cache-control'),'private, no-store');
 assert.equal(r.headers.get('x-content-type-options'),'nosniff');
 assert.equal(r.headers.get('access-control-allow-origin'),null);
 const out=await r.json();
 if(expect===200){assert.equal(out.version,1);assert.equal(out.source,'Control Block');assert.equal(out.asOf,date);assert.match(out.notice,/not diagnoses/);}
 return out;
}
test('authentication and explicit private owner-view marker fail closed before SQL',async()=>{
 const f=getFixture();
 for(const h of [{},{authorization:'Bearer '+'0'.repeat(64),'x-hq-private-view':'1'},{authorization:'Bearer '+key+'extra','x-hq-private-view':'1'},{authorization:key,'x-hq-private-view':'1'}]){
  await result(f,'category=activity'+range,401,{headers:h});
 }
 await result(f,'category=activity'+range,403,{headers:{authorization:'Bearer '+key}});
 await result(f,'category=activity'+range,405,{method:'POST'});
 assert.equal(f.calls.length,0);
 const badSecret=createControlReadHandler({sql:async()=>{throw Error('unexpected');},key:''});
 assert.equal((await badSecret(make('category=activity'+range))).status,401);
});
test('exact category, date bounds, period, section, unknown and duplicate params; no access on rejected scope',async()=>{
 const f=getFixture();
 const invalid=[
  '', 'category=activity','category=activity&from=2026-12-01','category=activity&from=2026-12-01&to=2027-01-01',
  'category=activity&from=2026-12-01&to=2026-12-32','category=activity&from=2026-02-30&to=2026-03-01','category=activity&from=2026-12-24&to=2026-12-01',
  'category=activity&from=2026-12-01&to=2026-12-24&date=2026-12-10','category=activity'+range+'&from=2026-12-02','category=activity'+range+'&category=vision',
  'category=conversations'+range,'category=messages'+range,'category=all'+range,'category=raw'+range,'category=search&q=foo','category=topics'+range+'&limit=10000',
  'category=plan_steps','category=plan_steps&period=current&field=other','category=vision&period=latest','category=weekly&period=2026-12-20','category=weekly&period=2026-12-20&section=goalProgress',
  'category=monthly&period=2026-13&section=goalProgress','category=monthly&period=2026-12-24&section=goalProgress','category=monthly&period=2026-12&section=content',
  'category=monthly&period=2026-12&section=goalProgress&includeRaw=1','category=activity&from=2026-12-01&to=2026-12-24&x=SELECT%20*'
 ];
 for(const q of invalid)await result(f,q,400);
 assert.equal(f.calls.length,0);
 assert.throws(()=>parseControlRequest(url+'/?category=activity'+range));
 const valid=parseControlRequest(url+'?category=activity&from=2026-12-01&to=2026-12-31');
 assert.equal(valid.timezone,'UTC');assert.equal(valid.endISO,'2027-01-01T00:00:00.000Z');
});
test('activity uses only daily counts and exact date filters, excludes raw returned columns and IDs',async()=>{
 const f=getFixture([[{day:'2026-12-02',entries:'5',conversations:'2',content:'LEAK',id:123,title:'LEAK'},{day:'2026-12-24',entries:'3',conversations:'1'}]]);
 const d=await result(f,'category=activity'+range);
 assert.equal(d.records.entries,8);assert.deepEqual(d.records.days,[{date:'2026-12-02',entries:5,conversations:2},{date:'2026-12-24',entries:3,conversations:1}]);
 assert.deepEqual(d.period,{from:'2026-12-01',to:'2026-12-24',timezone:'UTC'});
 assert.equal(d.coverage.complete,true);assert.doesNotMatch(JSON.stringify(d),/LEAK/);
 assert.equal(f.calls.length,1);
 assert.match(f.calls[0].query,/count\(DISTINCT conversation_id\)/i);
});
test('emotions represent only saved tags and valid scores; missing scores are null not zero, no clinical claims or text leak',async()=>{
 const f=getFixture([[{day:'2026-12-01',emotion:'hopeful',sentiment:0.6,content:'RAW PRIVATE ENTRY'},{day:'2026-12-01',emotion:'Hopeful',sentiment:0},{day:'2026-12-02',emotion:null,sentiment:null},{day:'2026-12-02',emotion:'Unstructured diagnosis: private detail',sentiment:5}]]);
 const d=await result(f,'category=emotions'+range);
 assert.deepEqual(d.records.daily,[{date:'2026-12-01',entries:2,scored:2,avgSentiment:0.3,dominantEmotion:'hopeful'},{date:'2026-12-02',entries:2,scored:0,avgSentiment:null,dominantEmotion:null}]);
 assert.deepEqual(d.records.emotionCounts,[{label:'hopeful',count:2}]);
 assert.equal(d.coverage.missingEmotion,2);assert.equal(d.coverage.missingSentiment,2);assert.doesNotMatch(JSON.stringify(d),/RAW PRIVATE|Unstructured diagnosis/);
 assert.match(f.calls[0].query,/day, emotion, sentiment FROM messages/);
});
test('tag categories request only one chosen field, report deduplicated per-entry frequency with literal bounded tags',async()=>{
 const fixture=[{tags:JSON.stringify(['sleep','sleep','work stress'])},{tags:JSON.stringify(['sleep','family'])},{tags:'[]'},{tags:JSON.stringify(['x'.repeat(100),{bad:true},'ok'])},{tags:'{malformed'}];
 for(const category of ['topics','worries','goals','relationships']){
  const f=getFixture([fixture]);const d=await result(f,'category='+category+range);
  assert.deepEqual(d.records.tags,[{label:'sleep',count:2},{label:'family',count:1},{label:'ok',count:1},{label:'work stress',count:1}]);
  assert.equal(d.coverage.invalidTagRows,2);assert.equal(d.coverage.complete,false);assert.equal(d.coverage.omitted,3);
  assert.match(f.calls[0].query,new RegExp('^SELECT '+category+' AS tags FROM messages'));
  assert.equal(f.calls.length,1);
 }
});
test('topic links use stored cooccurrence within chosen period, no inferred relationships',async()=>{
 const f=getFixture([[{tags:'["garden","weekend"]'},{tags:'["garden","weekend","family"]'},{tags:'["family"]'}]]);
 const d=await result(f,'category=topic_links'+range);
 assert.equal(d.records.tags.length,3);assert.deepEqual(d.records.links.find(x=>x.topics.join('|')==='garden|weekend'),{topics:['garden','weekend'],cooccurrences:2});
 assert.equal(d.coverage.complete,true);assert.match(f.calls[0].query,/^SELECT topics AS tags FROM messages/);
});
test('scan and display limits are reported, including top lists and bounded tag rows',async()=>{
 const rows=Array.from({length:501},(_,i)=>({tags:JSON.stringify(['tag'+(i%15)])}));
 const f=getFixture([rows]);const d=await result(f,'category=topics'+range);
 assert.equal(d.coverage.checkedRows,500);assert.equal(d.coverage.complete,false);assert.equal(d.records.tags.length,10);assert.equal(d.coverage.tagListTruncated,true);
 const f2=getFixture([Array.from({length:501},()=>({day:'2026-12-24',emotion:'calm',sentiment:.5}))]);
 const d2=await result(f2,'category=emotions'+range);assert.equal(d2.coverage.checkedRows,500);assert.equal(d2.coverage.complete,false);assert.equal(d2.records.daily[0].entries,500);
});
test('plan status projects only booleans/count and current plan fields require one exact explicit category',async()=>{
 const f=getFixture([[{onboarded_at:'2026-12-01T10:00:00.000Z',has_vision:true,has_obstacles:false,growth_plan:'["DO NOT EXPOSE THIS STEP","step two"]',id:52}]]);
 const d=await result(f,'category=plan_status&period=current');
 assert.deepEqual(d.records,{onboardedAt:'2026-12-01T10:00:00.000Z',hasFutureVision:true,hasObstacles:false,storedPlanSteps:2});
 assert.doesNotMatch(JSON.stringify(d),/DO NOT EXPOSE|step two/);
 assert.match(f.calls[0].query,/SELECT onboarded_at/);
 for(const [category,field,value] of [['plan_steps','growth_plan','["step one","step two"]'],['plan_gap_notes','plan_gap_notes','["gap note"]'],['vision','future_vision','saved vision'],['obstacles','obstacles','saved obstacles']]){
  const fixture=getFixture([[{note:value,ignored:'LEAK'}]]);const x=await result(fixture,'category='+category+'&period=current');
  assert.doesNotMatch(JSON.stringify(x),/LEAK/);assert.match(fixture.calls[0].query,new RegExp('^SELECT '+field+' AS note FROM profile'));
  if(category==='vision'||category==='obstacles')assert.equal(x.records.text,value);else assert.deepEqual(x.records.items,JSON.parse(value));
 }
});
test('saved weekly/monthly sections are exact SQL json projections, malformed/missing/truncated states separate',async()=>{
 // The adapter receives only selected JSON field and exact saved period, not
 // the entire reflection content. Inject unrelated fixture fields to prove
 // response uses a closed projection even if SQL accidentally returns more.
 const weekly=getFixture([[{week_start:'2026-12-20',week_end:'2026-12-26',created_at:date,section:['Saved reflection item'],content:{private:'LEAK'},id:4}]]);
 const w=await result(weekly,'category=weekly&period=2026-12-20&section=nextSteps');
 assert.deepEqual(w.records,{section:'nextSteps',items:['Saved reflection item'],generatedAt:date,endedOn:'2026-12-26'});
 assert.deepEqual(weekly.calls[0].params,['nextSteps','2026-12-20']);
 assert.match(weekly.calls[0].query,/content::jsonb -> \$1::text AS section/);assert.doesNotMatch(JSON.stringify(w),/LEAK/);
 const monthly=getFixture([[{year:2026,month:12,created_at:date,section:['A'.repeat(800),{unexpected:'LEAK'},...Array(10).fill('short.')] }]]);
 const m=await result(monthly,'category=monthly&period=2026-12&section=goalProgress');
 assert.deepEqual(monthly.calls[0].params,['goalProgress',2026,12]);assert.equal(m.coverage.complete,false);assert.equal(m.coverage.truncated,true);assert.equal(m.coverage.malformed,true);assert.equal(m.records.items[0].length,750);assert.equal(m.records.items.length,9);
 assert.doesNotMatch(JSON.stringify(m),/LEAK/);
 const absent=getFixture([[]]);const a=await result(absent,'category=monthly&period=2026-12&section=goalProgress');
 assert.equal(a.state,'not_found');assert.equal(a.records,null);
 const nullSection=getFixture([[{year:2026,month:12,created_at:date,section:null}]]);
 const n=await result(nullSection,'category=monthly&period=2026-12&section=goalProgress');assert.equal(n.coverage.sectionMissing,true);assert.deepEqual(n.records.items,[]);
});
test('database unavailable / malformed records are not zero and raw exceptions never leak',async()=>{
 for(const fixture of [new Error('DATABASE_URL secret or journal content LEAK'),[{day:'2026-12-01',entries:'NaN',conversations:'2'}],[{day:'2026-12-04',entries:'2',conversations:'5'}],[{day:'2026-12-25',entries:'2',conversations:'1'}]]){
  const f=getFixture([fixture]);const d=await result(f,'category=activity'+range,503);assert.doesNotMatch(JSON.stringify(d),/LEAK|DATABASE_URL|NaN/);assert.equal(d.records,undefined);
 }
 const empty=getFixture([[]]);const d=await result(empty,'category=activity'+range);assert.equal(d.records.entries,0);assert.equal(d.coverage.complete,true);
});
test('middleware exception is one exact GET; existing service routes untouched; route imports no model and does no writes',()=>{
 const m=readFileSync(new URL('../middleware.js',import.meta.url),'utf8');
 assert.match(m,/pathname === '\/api\/hq-control-read' && req.method === 'GET'/);
 assert.match(m,/pathname === '\/api\/hq-reflections' && req.method === 'GET'/);
 assert.doesNotMatch(m,/startsWith\('\/api\/hq-control-read/);
 const route=readFileSync(new URL('../app/api/hq-control-read/route.js',import.meta.url),'utf8');
 assert.match(route,/HQ_REFLECTIONS_READ_KEY/);
 assert.doesNotMatch(route,/anthropic|ensureSchema|process\.env\.TELLO_CLAUDE_BRIDGE_KEY|POST|PATCH|DELETE/i);
});
