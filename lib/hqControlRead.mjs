// Private, explicitly requested HQ projections. The model/chat routes never
// import this module. No SELECT *, raw messages, conversation titles, IDs,
// generation, external fetch, schema changes, or other database writes.
import { timingSafeEqual } from 'node:crypto';

export const CONTROL_READ_PATH = '/api/hq-control-read';
const DATE_CATEGORIES = new Set(['activity','emotions','topics','worries','goals','relationships','topic_links']);
const PLAN_CATEGORIES = new Set(['plan_status','plan_steps','vision','obstacles','plan_gap_notes']);
const SECTIONS = ['mainEmotions','mainEvents','recurringPatterns','handledWell','workOn','nextSteps','longTermPatterns','goalProgress','blindSpots','planGapNotes'];
const DAY_MS = 86_400_000, MAX_DAYS = 31, MAX_SCAN=500, MAX_ITEMS=10, MAX_TEXT=750;
const HEADERS = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
const NOTICE = 'Saved Control Block records only. AI-tagged emotions, sentiment scores and reflection text are journal observations, not diagnoses or medical advice. No new reflection or model response was generated.';
const json = (data,status=200) => Response.json(data,{status,headers:HEADERS});

function dateValue(s) {
 if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s)||s.slice(0,4)<'1900'||s.slice(0,4)>'2099')return null;
 const ms=Date.parse(s+'T00:00:00.000Z');
 return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===s?ms:null;
}
function validTimestamp(s){
 if(typeof s!=='string'||s.length>30||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s))return null;
 if(dateValue(s.slice(0,10))===null)return null;
 const n=Date.parse(s);
 if(!Number.isFinite(n))return null;
 const iso=new Date(n).toISOString();
 return iso.slice(0,19)===s.slice(0,19)?s:null;
}
function safeInteger(value){
 const n=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
 if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid stored count');
 return n;
}
function text(value,cap=MAX_TEXT) {
 if(typeof value!=='string')return {value:null,truncated:false,invalid:value!==undefined&&value!==null};
 const trimmed=value.trim();
 return {value:trimmed?trimmed.slice(0,cap):null,truncated:trimmed.length>cap,invalid:false};
}
function parsedArray(raw,max=MAX_ITEMS,cap=MAX_TEXT) {
 if(typeof raw==='string'){
  if(raw.length>100000)return {items:[],truncated:true,invalid:true,storedCount:null};
  try{raw=JSON.parse(raw);}catch{return {items:[],truncated:false,invalid:true,storedCount:null};}
 }
 if(raw===null||raw===undefined)return {items:[],truncated:false,invalid:false,storedCount:null};
 if(!Array.isArray(raw))return {items:[],truncated:false,invalid:true,storedCount:null};
 const items=[];let truncated=raw.length>max,invalid=false;
 // Only inspect the displayed slots, and never return objects, nested arrays
 // or unexpected fields. Truncated or malformed text is explicitly flagged.
 for(const x of raw.slice(0,max)){
  const t=text(x,cap);
  if(t.invalid||!t.value){invalid=true;continue;}
  truncated ||= t.truncated;items.push(t.value);
 }
 return {items,truncated,invalid,storedCount:raw.length};
}
function dateRange(p) {
 const from=p.get('from'),to=p.get('to'),start=dateValue(from),end=dateValue(to);
 if(start===null||end===null||end<start||end-start>(MAX_DAYS-1)*DAY_MS)throw Error('Use exact from/to dates (YYYY-MM-DD) up to 31 inclusive days.');
 return {from,to,startISO:new Date(start).toISOString(),endISO:new Date(end+DAY_MS).toISOString(),timezone:'UTC'};
}
function shapePeriod(q,set) {
 if([...q.keys()].some(k=>!set.includes(k))||set.some(k=>q.getAll(k).length!==1))throw Error('Unexpected or missing query parameters.');
}
export function parseControlRequest(url) {
 const u=new URL(url),p=u.searchParams;
 if(u.pathname!==CONTROL_READ_PATH)throw Error('Unknown path.');
 if(p.getAll('category').length!==1)throw Error('Choose exactly one category.');
 const category=p.get('category');
 if(DATE_CATEGORIES.has(category)){
  shapePeriod(p,['category','from','to']);
  return {category,...dateRange(p)};
 }
 if(PLAN_CATEGORIES.has(category)){
  shapePeriod(p,['category','period']);
  if(p.get('period')!=='current')throw Error('Plan data is only available for the explicitly selected current saved plan.');
  return {category,period:'current'};
 }
 if(category==='weekly'||category==='monthly'){
  shapePeriod(p,['category','period','section']);
  const period=p.get('period'),section=p.get('section'),max=category==='weekly'?6:SECTIONS.length;
  if(!SECTIONS.slice(0,max).includes(section))throw Error('Choose one available saved reflection section.');
  if(category==='weekly'&&dateValue(period)===null)throw Error('Weekly reflection requires its exact saved week-start date.');
  if(category==='monthly'&&(!/^\d{4}-\d{2}$/.test(period)||dateValue(period+'-01')===null))throw Error('Monthly reflection requires YYYY-MM.');
  return {category,period,section};
 }
 throw Error('Unsupported Control Block category.');
}
function authorized(req,key) {
 const match=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.get('authorization')||'');
 return typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&!!match&&timingSafeEqual(Buffer.from(match[1]),Buffer.from(key));
}
function coverage(checkedRows,{complete=true,omitted=0,...extra}={}){
 return {checkedRows,complete,omitted,...extra};
}
function base(scope,now) {
 return {version:1,source:'Control Block',category:scope.category,period:scope.from?{from:scope.from,to:scope.to,timezone:'UTC'}:scope.period==='current'?{kind:'current_saved'}:{kind:scope.category,period:scope.period,...(scope.section?{section:scope.section}:{})},asOf:now.toISOString(),notice:NOTICE};
}
const finiteSentiment=s=>typeof s==='number'&&Number.isFinite(s)&&s>=-1&&s<=1;
const boundedEmotion=s=>typeof s==='string'&&/^[\p{L}][\p{L}-]{0,29}$/u.test(s.trim())?s.trim().toLowerCase():null;
function tagValues(raw){
 // Model-produced short labels are displayed only to the owner, as literal
 // text; reject unexpected long/malformed entries rather than presenting them
 // as a normal aggregate. Never echo raw model or journal text.
 if(raw===null||raw===undefined)return {values:[],invalid:false,omitted:0};
 if(typeof raw!=='string'||raw.length>4096)return {values:[],invalid:true,omitted:1};
 let a;
 try{a=JSON.parse(raw);}catch{return {values:[],invalid:true,omitted:1};}
 if(!Array.isArray(a))return {values:[],invalid:true,omitted:1};
 const values=new Set();let invalid=a.length>8,omitted=Math.max(0,a.length-8);
 for(const item of a.slice(0,8)){
  if(typeof item!=='string'){invalid=true;omitted++;continue;}
  const label=item.trim().replace(/\s+/g,' ');
  if(!label||label.length>64||label.split(' ').length>6||/[\p{Cc}<>]/u.test(label)){invalid=true;omitted++;continue;}
  values.add(label);
 }
 return {values:[...values],invalid,omitted};
}
function countMap(m,key) {m.set(key,(m.get(key)||0)+1);}
function tops(m,limit){return [...m.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'en')).slice(0,limit).map(([label,count])=>({label,count}));}

async function activity(sql,scope){
 const rows=await sql`SELECT substring(created_at,1,10) AS day, count(*)::text AS entries, count(DISTINCT conversation_id)::text AS conversations FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} GROUP BY substring(created_at,1,10) ORDER BY day`;
 if(!Array.isArray(rows)||rows.length>MAX_DAYS)throw Error('Invalid daily count rows');
 const seen=new Set(),days=[];
 for(const r of rows){
  if(dateValue(r.day)===null||r.day<scope.from||r.day>scope.to||seen.has(r.day))throw Error('Invalid saved date');
  seen.add(r.day);
  const entries=safeInteger(r.entries),conversations=safeInteger(r.conversations);
  if(conversations>entries)throw Error('Invalid saved conversation count');
  days.push({date:r.day,entries,conversations});
 }
 let entries=0;
 for(const d of days)entries=safeInteger(entries+d.entries);
 return {state:'available',records:{entries,days},coverage:coverage(days.length,{complete:true,unit:'daily_aggregates',entryCount:entries})};
}
async function emotionStats(sql,scope){
 const rows=await sql`SELECT substring(created_at,1,10) AS day, emotion, sentiment FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} ORDER BY created_at, id LIMIT 501`;
 if(!Array.isArray(rows)||rows.length>MAX_SCAN+1)throw Error('Invalid aggregate response');
 const checked=rows.slice(0,MAX_SCAN);let missingEmotion=0,missingSentiment=0;
 const buckets=new Map(),all=new Map();
 for(const r of checked){
  if(dateValue(r.day)===null||r.day<scope.from||r.day>scope.to)throw Error('Invalid saved date');
  if(!buckets.has(r.day))buckets.set(r.day,{date:r.day,entries:0,sum:0,scored:0,emotions:new Map()});
  const d=buckets.get(r.day);d.entries++;
  const e=boundedEmotion(r.emotion);
  if(e){countMap(d.emotions,e);countMap(all,e);}else missingEmotion++;
  if(finiteSentiment(r.sentiment)){d.sum+=r.sentiment;d.scored++;}else missingSentiment++;
 }
 const days=[...buckets.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(d=>({date:d.date,entries:d.entries,scored:d.scored,avgSentiment:d.scored?Number((d.sum/d.scored).toFixed(3)):null,dominantEmotion:tops(d.emotions,1)[0]?.label||null}));
 return {state:'available',records:{daily:days,emotionCounts:tops(all,MAX_ITEMS)},coverage:coverage(checked.length,{complete:rows.length<=MAX_SCAN,unit:'tagged_user_entries',missingEmotion,missingSentiment,distinctEmotionCount:all.size,returnedEmotionCount:Math.min(MAX_ITEMS,all.size),emotionListTruncated:all.size>MAX_ITEMS})};
}
async function tagRows(sql,scope){
 // Fixed SQL for every allowable column: the caller cannot name columns or
 // tables. Only the chosen label category is read, never related journal data.
 switch(scope.category){
  case 'worries':return sql`SELECT worries AS tags FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} ORDER BY created_at, id LIMIT 501`;
  case 'goals':return sql`SELECT goals AS tags FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} ORDER BY created_at, id LIMIT 501`;
  case 'relationships':return sql`SELECT relationships AS tags FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} ORDER BY created_at, id LIMIT 501`;
  case 'topics':case 'topic_links':return sql`SELECT topics AS tags FROM messages WHERE role = 'user' AND created_at >= ${scope.startISO} AND created_at < ${scope.endISO} ORDER BY created_at, id LIMIT 501`;
  default:throw Error('Invalid tag category');
 }
}
async function tagStats(sql,scope){
 const rows=await tagRows(sql,scope);
 if(!Array.isArray(rows)||rows.length>MAX_SCAN+1)throw Error('Invalid aggregate response');
 const checked=rows.slice(0,MAX_SCAN),counts=new Map(),pairCounts=new Map();
 const withLinks=scope.category==='topic_links';let missing=0,invalidRows=0,omitted=0;
 for(const r of checked){
  const parsed=tagValues(r.tags);
  if(!parsed.values.length)missing++;
  if(parsed.invalid)invalidRows++;
  omitted+=parsed.omitted;
  for(const t of parsed.values)countMap(counts,t);
  if(withLinks){
   const a=parsed.values.sort();
   for(let i=0;i<a.length;i++)for(let j=i+1;j<a.length;j++)countMap(pairCounts,JSON.stringify([a[i],a[j]]));
  }
 }
 const tags=tops(counts,MAX_ITEMS);
 const eligible=new Set(tags.map(x=>x.label));
 const eligiblePairs=new Map([...pairCounts].filter(([k])=>JSON.parse(k).every(x=>eligible.has(x))));
 const links=withLinks?tops(eligiblePairs,MAX_ITEMS).map(x=>({topics:JSON.parse(x.label),cooccurrences:x.count})):undefined;
 return {state:'available',records:{tags,...(withLinks?{links}:{})},coverage:coverage(checked.length,{complete:rows.length<=MAX_SCAN&&invalidRows===0,unit:'tagged_user_entries',omitted,missingOrEmptyTags:missing,invalidTagRows:invalidRows,distinctTagCount:counts.size,returnedTagCount:tags.length,tagListTruncated:counts.size>tags.length,...(withLinks?{distinctPairCount:pairCounts.size,returnedPairCount:links.length,linkListTruncated:pairCounts.size>links.length}:{})})};
}
async function plan(sql,scope){
 let rows;
 switch(scope.category){
  case 'plan_status':{
   rows=await sql`SELECT onboarded_at, (future_vision IS NOT NULL AND btrim(future_vision)<>'') AS has_vision, (obstacles IS NOT NULL AND btrim(obstacles)<>'') AS has_obstacles, growth_plan FROM profile WHERE id=1 LIMIT 1`;
   if(!rows[0])return {state:'not_found',records:null,coverage:coverage(0)};
   const r=rows[0];
   if(typeof r.has_vision!=='boolean'||typeof r.has_obstacles!=='boolean')throw Error('Invalid saved profile flags');
   const onboarded=validTimestamp(r.onboarded_at);
   const steps=parsedArray(r.growth_plan,MAX_ITEMS,MAX_TEXT);
   return {state:'available',records:{onboardedAt:onboarded,hasFutureVision:r.has_vision,hasObstacles:r.has_obstacles,storedPlanSteps:steps.storedCount},coverage:coverage(1,{complete:!steps.invalid&&(r.onboarded_at==null||onboarded!==null),malformedPlan:steps.invalid})};
  }
  case 'plan_steps':
   rows=await sql`SELECT growth_plan AS note FROM profile WHERE id=1 LIMIT 1`;break;
  case 'plan_gap_notes':
   rows=await sql`SELECT plan_gap_notes AS note FROM profile WHERE id=1 LIMIT 1`;break;
  case 'vision':
   rows=await sql`SELECT future_vision AS note FROM profile WHERE id=1 LIMIT 1`;break;
  case 'obstacles':
   rows=await sql`SELECT obstacles AS note FROM profile WHERE id=1 LIMIT 1`;break;
  default:throw Error('Unsupported saved plan');
 }
 if(!rows[0])return {state:'not_found',records:null,coverage:coverage(0)};
 if(scope.category==='plan_steps'||scope.category==='plan_gap_notes'){
  const p=parsedArray(rows[0].note);
  return {state:'available',records:{items:p.items},coverage:coverage(1,{complete:!p.invalid&&!p.truncated,storedCount:p.storedCount,returnedCount:p.items.length,malformed:p.invalid,truncated:p.truncated})};
 }
 const v=text(rows[0].note,1200);
 return {state:'available',records:{text:v.value},coverage:coverage(1,{complete:!v.invalid&&!v.truncated,malformed:v.invalid,truncated:v.truncated})};
}
async function reflection(sql,scope){
 const rows=scope.category==='weekly'?
  await sql`SELECT week_start, week_end, created_at, content::jsonb -> ${scope.section}::text AS section FROM weekly_reflections WHERE week_start = ${scope.period} LIMIT 1`:
  await sql`SELECT year, month, created_at, content::jsonb -> ${scope.section}::text AS section FROM monthly_reflections WHERE year = ${Number(scope.period.slice(0,4))} AND month = ${Number(scope.period.slice(5,7))} LIMIT 1`;
 if(!rows[0])return {state:'not_found',records:null,coverage:coverage(0)};
 const r=rows[0];let endedOn=null;
 if(scope.category==='weekly'){
  if(r.week_start!==scope.period||dateValue(r.week_end)===null||r.week_end<scope.period)throw Error('Invalid saved reflection period');
  endedOn=r.week_end;
 }else{
  if(String(r.year)+'-'+String(r.month).padStart(2,'0')!==scope.period)throw Error('Invalid saved reflection period');
 }
 const generatedAt=validTimestamp(r.created_at),p=parsedArray(r.section,MAX_ITEMS,MAX_TEXT);
 return {state:'available',records:{section:scope.section,items:p.items,generatedAt,...(endedOn?{endedOn}:{})},coverage:coverage(1,{complete:!p.invalid&&!p.truncated&&generatedAt!==null,storedCount:p.storedCount,returnedCount:p.items.length,sectionMissing:r.section===null||r.section===undefined,malformed:p.invalid,truncated:p.truncated,generatedAtKnown:generatedAt!==null})};
}

export function createControlReadHandler({sql,key,directKey,now=()=>new Date()}) {
 if(typeof sql!=='function')throw Error('Missing read adapter');
 return async function controlRead(req){
  if(req.method!=='GET')return json({error:'Method not allowed'},405);
  // Same scoped service secret already authorized for the private HQ
  // server and existing reflection view. The constant header is only an
  // explicit intent marker; it is never an authentication substitute.
  const hqOK=authorized(req,typeof key==='function'?key():key);
  const directOK=authorized(req,typeof directKey==='function'?directKey():directKey);
  if(!hqOK&&!directOK)return json({error:'Unauthorized'},401);
  if(req.headers.get('x-hq-private-view')!=='1')return json({error:'Private owner view required'},403);
  let scope;
  try{scope=parseControlRequest(req.url);}catch{return json({error:'Choose one supported category and exact dates or saved period; no open-ended or additional query parameters.'},400);}
  try{
   const result=scope.category==='activity'?await activity(sql,scope):scope.category==='emotions'?await emotionStats(sql,scope):DATE_CATEGORIES.has(scope.category)?await tagStats(sql,scope):PLAN_CATEGORIES.has(scope.category)?await plan(sql,scope):await reflection(sql,scope);
   return json({...base(scope,now()),...result});
  }catch{
   // No raw exceptions, credentials, SQL or stored content in error replies.
   // A missing table/malformed DB response isn't silently reported as zero.
   return json({error:'Saved Control Block data is unavailable for that requested scope.'},503);
  }
 };
}
