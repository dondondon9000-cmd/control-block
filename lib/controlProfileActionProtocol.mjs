// Exact owner profile-field action protocol, shared server-side.
export const PATH='/api/hq-control-profile-action',TTL=120000;
export const ACTIONS=Object.freeze(['replace_future_vision','replace_obstacles']);
export const ownerOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{8,240}$/.test(x);
export const keyOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export const exact=(x,ks)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const credential=/\b(?:sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_.-]{20,}|Bearer\s+[A-Za-z0-9_.-]{10,})\b/i;
const text=(s,max)=>typeof s==='string'&&s.length>=1&&s.length<=max&&s.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(s)&&!credential.test(s);
export const afterOK=x=>text(x,500)&&x===x.trim();
// Existing stored text is not a new edit. Preserve its exact raw form,
// including empty text, LF, CR and TAB. Bound the response to fit the relay.
export const MAX_BEFORE=64000;
 // Valid UTF-16 text contributes at most 3 UTF-8 bytes per code unit.
 // JSON escapes contribute at most 2 chars per allowed unit; reserve space
 // for a 500-character replacement, bounded signed ticket and metadata.
 export const MAX_PROFILE_RESPONSE_BYTES=205000,MAX_PROFILE_RESPONSE_CHARS=140000;
export function storedBeforeReason(x){
 if(x===null)return null;
 if(typeof x!=='string')return 'existing_value_type';
 if(x.length>MAX_BEFORE)return 'existing_value_too_long';
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(x)||credential.test(x)||/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(x))return 'existing_value_unsafe';
 return null;
}
export const beforeOK=x=>storedBeforeReason(x)===null;
export const profileFailureReasons=Object.freeze(['existing_row_invalid','existing_revision_invalid','existing_value_type','existing_value_too_long','existing_value_unsafe','preview_internal']);
export const revOK=x=>typeof x==='string'&&/^(?:0|[1-9]\d{0,9})$/.test(x)&&Number(x)<=4294967295;
const codeOK=x=>typeof x==='string'&&/^[a-f0-9]{10}$/.test(x);
const b64=s=>btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const decode=s=>new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(s.length/4)*4,'=')),c=>c.charCodeAt(0)));
const enc=new TextEncoder(),hmacKey=(key,ops)=>crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,ops);
const hex=a=>Array.from(new Uint8Array(a),b=>b.toString(16).padStart(2,'0')).join('');
export const same=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0};
const mac=async(k,s)=>hex(await crypto.subtle.sign('HMAC',await hmacKey(k,['sign']),enc.encode(s)));
export const beforeDigest=(key,action,rev,before)=>mac(key,'control-profile-before-v1.'+JSON.stringify([action,rev,before]));
export const phrase=c=>'confirm control profile '+c;
export const parse=x=>{
 if(exact(x,['operation'])&&x.operation==='status')return x;
 if(exact(x,['operation','action','text'])&&x.operation==='preview'&&ACTIONS.includes(x.action)&&afterOK(x.text))return x;
 if(exact(x,['operation','ticket','confirmation'])&&x.operation==='confirm'&&typeof x.ticket==='string'&&x.ticket.length<=4096&&typeof x.confirmation==='string'&&x.confirmation.length<=80)return x;
 return null;
};
export async function seal(key,p){const part=b64(JSON.stringify(p));return part+'.'+await mac(key,'control-profile-preview-v1.'+part);}
export async function inspect(key,owner,ticket,now){
 if(!keyOK(key)||!ownerOK(owner)||typeof ticket!=='string'||ticket.length>4096||!Number.isSafeInteger(now))return null;
 try{const [part,sig,extra]=ticket.split('.');if(extra!==undefined||!/^[A-Za-z0-9_-]+$/.test(part)||!/^[a-f0-9]{64}$/.test(sig))return null;
 const bytes=Uint8Array.from(sig.match(/../g),x=>parseInt(x,16));
 if(!await crypto.subtle.verify('HMAC',await hmacKey(key,['verify']),bytes,enc.encode('control-profile-preview-v1.'+part)))return null;
 const raw=decode(part),p=JSON.parse(raw);
 return b64(raw)===part&&exact(p,['v','owner','action','text','revision','beforeDigest','code','issuedAt','expiresAt'])&&p.v===1&&p.owner===owner&&ACTIONS.includes(p.action)&&afterOK(p.text)&&revOK(p.revision)&&typeof p.beforeDigest==='string'&&/^[a-f0-9]{64}$/.test(p.beforeDigest)&&codeOK(p.code)&&Number.isSafeInteger(p.issuedAt)&&Number.isSafeInteger(p.expiresAt)&&p.expiresAt-p.issuedAt===TTL&&p.issuedAt<=now&&p.expiresAt>now?p:null;
 }catch{return null;}
}