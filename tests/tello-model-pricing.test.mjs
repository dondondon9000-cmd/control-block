import test from 'node:test';
import assert from 'node:assert/strict';
import {costMicros,selectTelloModel,modelRequestOptions,OLD,NEW} from '../lib/tello-model-pricing.mjs';
test('exact model allowlist and existing client legacy compatibility',()=>{
 assert.equal(selectTelloModel(undefined,OLD),OLD);assert.equal(selectTelloModel(NEW,OLD),NEW);assert.equal(selectTelloModel('claude-opus-5-6',OLD),null);assert.equal(selectTelloModel(null,OLD),null);
});
test('new cost is 90% lower at equivalent small token counts without resetting cap',()=>{
 assert.equal(costMicros(OLD,10000,2000),20000);assert.equal(costMicros(NEW,10000,2000),2000);
 assert.equal(costMicros(NEW,100001,1000),52501);assert.equal(costMicros(NEW,1000,100,{cache_read_input_tokens:1000,cache_creation_input_tokens:1000}),360);
});
test('new model omits unsupported sampling parameters and preserves old config',()=>{
 assert.deepEqual(modelRequestOptions(OLD),{temperature:.3});assert.deepEqual(modelRequestOptions(NEW),{thinking:{type:'adaptive'},output_config:{effort:'low'}});
});
