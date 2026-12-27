// Only these exact model identities may use Tello's separate bridge.
// Control Block's own model, data and therapy routes are not modified.
export const OLD='claude-haiku-4-5',NEW='claude-haiku-5-5';
export const selectTelloModel=(requested,fallback)=>requested===undefined?fallback:requested===OLD||requested===NEW?requested:null;
export function costMicros(model,input,output,usage={}){
 if(![OLD,NEW].includes(model)||![input,output].every(x=>Number.isSafeInteger(x)&&x>=0))throw Error('Invalid usage');
 const read=Number(usage.cache_read_input_tokens||0),write=Number(usage.cache_creation_input_tokens||0);
 if(![read,write].every(x=>Number.isSafeInteger(x)&&x>=0))throw Error('Invalid cache usage');
 // No explicit cache writes requested. Charge the higher 1h write rate if
 // they appear, and switch to the upper context rate on large prompts.
 const total=input+read+write, hi=total>100000;
 const rates=model===OLD?[1,5,.1,2]:hi?[.5,2.5,.05,1]:[.1,.5,.01,.2];
 return Math.ceil(input*rates[0]+output*rates[1]+read*rates[2]+write*rates[3]);
}
export function modelRequestOptions(model){
 if(model===OLD)return {temperature:.3};
 if(model===NEW)return {thinking:{type:'adaptive'},output_config:{effort:'low'}};
 throw Error('Unsupported model');
}
