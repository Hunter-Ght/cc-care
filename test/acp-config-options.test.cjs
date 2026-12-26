'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sanitizeConfigOptions,validateSetConfigOption}=require('../runtime/acp-config-options.cjs');

const value=(id='model-a')=>({value:id,name:id});
const select=(id='model',category='model',choices=[value(),value('model-b')],currentValue='model-a')=>({
  id,name:id,category,type:'select',currentValue,options:choices,
});
const reject=fn=>assert.throws(fn,/Restricted ACP config option policy violation/);

test('ACP config options expose only reviewed categories and select controls, with no metadata extension',()=>{
 const model={...select(),_meta:{account:'not-to-be-forwarded'},description:'Models',
   options:[{...value(),_meta:{secret:'not-to-be-forwarded'},description:'Default'},value('model-b')]};
 const effort=select('effort','thought_level',[value('high'),value('max')],'high');
 const fast=select('fast','speed',[value('normal'),value('fast')],'normal');
 const context=select('context_size','model_config',[value('200k'),value('1M')],'200k');
 const mixed=[model,select('permission','mode'),select('ultracode','model_config'),effort,
   {...select('fast_boolean','speed'),type:'boolean',currentValue:false},
   select('proxy','model_config'),select('other','_custom'),fast,context];
 const result=sanitizeConfigOptions(mixed);
 assert.deepEqual(result.options.map(x=>x.id),['model','effort','fast','context_size']);
 assert.deepEqual(result.options[0],{
   id:'model',name:'model',category:'model',type:'select',currentValue:'model-a',
   options:[{value:'model-a',name:'model-a',description:'Default'},value('model-b')],description:'Models',
 });
 assert.deepEqual([...result.allowed.get('effort')],['high','max']);
 assert.deepEqual([...result.allowed.get('fast')],['normal','fast']);
 assert.deepEqual([...result.allowed.get('context_size')],['200k','1M']);
 assert.equal(result.allowed.has('permission'),false);
 assert.equal(result.allowed.has('proxy'),false);
 assert.equal(result.allowed.has('ultracode'),false);
 assert.equal(JSON.stringify(result.options).includes('_meta'),false);
 assert.ok(model._meta);
});

test('flat and grouped selects sanitize safely and retain order with unique IDs',()=>{
 const grouping=[{group:'recommended',name:'Recommended',_meta:{x:1},
   options:[value(),value('model-b')]},{group:'others',name:'Others',options:[value('vendor/model-c:1')]}];
 const result=sanitizeConfigOptions([select('model','model',grouping)]);
 assert.deepEqual(result.options[0].options,[{group:'recommended',name:'Recommended',options:[value(),value('model-b')]},
  {group:'others',name:'Others',options:[value('vendor/model-c:1')]}]);
 assert.deepEqual([...result.allowed.get('model')],['model-a','model-b','vendor/model-c:1']);
 assert.deepEqual(validateSetConfigOption({sessionId:'s1',configId:'model',value:'vendor/model-c:1'},result.allowed),
  {sessionId:'s1',configId:'model',value:'vendor/model-c:1'});
});

test('malformed advertisements, collisions and out-of-bounds metadata are refused',()=>{
 const base=select();
 for(const input of [
   null,{},new Array(33).fill(base),[base,{...base,category:'mode'}],[{...base,id:'bad\n'}],
   [null],[{...base,name:'a'.repeat(201)}],[{...base,name:'\u202emodel'}],
   [{...base,description:'a'.repeat(201)}],[{...base,currentValue:'unknown'}],
   [{...base,options:[]}],[{...base,options:[value(),value()]}],
   [{...base,options:[value(),{...value('model-b'),name:'\n'}]}],
   [{...base,options:[value(),{...value('model-b'),value:42}]}],
   [{...base,options:[value(),{...value('model-b'),value:'x'.repeat(257)}]}],
   [{...base,options:[value(),{group:'g',name:'g',options:[value('model-b')]}]}],
   [{...base,options:[{group:'g',name:'g',options:[value()]},value('model-b')]}],
   [{...base,options:[{group:'g',name:'g',options:[value()]},{group:'g',name:'g2',options:[value('model-b')]}]}],
   [{...base,options:[{group:'g',name:'g',options:[value()]},{group:'g2',name:'g2',options:[value()]}]}],
   [{...base,options:[{group:'g',name:'g',options:[value(),{group:'nested',name:'nested',options:[value()]}]}]}],
   [{...base,options:[{group:'g',name:'g',options:[]}]}],
   [{...base,options:[value(),,value('model-b')]}],
   [{...base,options:Array.from({length:129},(_,i)=>value(i===0?'model-a':'m'+i))}],
   [select('context_size','model_config',[value('bypass')],'bypass')],
   [select('context_size','model_config',[value('11M')],'11M')],
 ]) reject(()=>sanitizeConfigOptions(input));
});

test('unsupported boolean, mode, unreviewed IDs and category mismatch cannot be selected',()=>{
 const result=sanitizeConfigOptions([
  {...select('fast','speed'),type:'boolean',currentValue:false},
  select('mode','model_config'),
  select('allow_permission','model'),
  select('model','mode'),
  select('reasoning','thought_level'),
  select('provider','model'),
  select('ultracode','model_config'),
 ]);
 assert.deepEqual(result.options,[]);
 assert.equal(result.allowed.size,0);
 for(const configId of ['fast','mode','allow_permission','model','reasoning','provider','ultracode']){
  reject(()=>validateSetConfigOption({sessionId:'s1',configId,value:'model-a'},result.allowed));
 }
 assert.deepEqual(sanitizeConfigOptions(undefined),{options:[],allowed:new Map()});
});

test('selection requires matching session-local snapshot, exact known value, no booleans or extensions',()=>{
 const a=sanitizeConfigOptions([select()]);
 const b=sanitizeConfigOptions([select('model','model',[value('model-c')],'model-c')]);
 const good={sessionId:'s1',configId:'model',value:'model-b'};
 assert.deepEqual(validateSetConfigOption(good,a.allowed),good);
 assert.deepEqual(validateSetConfigOption({...good,type:'select'},a.allowed),good);
 for(const params of [
  {...good,sessionId:''},{...good,sessionId:17},{...good,value:true},{...good,value:'model-c'},
  {...good,type:'boolean'},{...good,configId:'mode'},{...good,_meta:{x:1}},{...good,account:'other'},
  {...good,configId:'__proto__'},null,{},[good],
 ]) reject(()=>validateSetConfigOption(params,a.allowed));
 reject(()=>validateSetConfigOption(good,b.allowed));
 reject(()=>validateSetConfigOption({...good,configId:'mode'},new Map([['mode',new Set(['model-b'])]])));
 const changed=sanitizeConfigOptions([select('model','model',[value('model-a')])]);
 reject(()=>validateSetConfigOption(good,changed.allowed));
 assert.deepEqual(validateSetConfigOption({...good,value:'model-a'},changed.allowed),{...good,value:'model-a'});
});
