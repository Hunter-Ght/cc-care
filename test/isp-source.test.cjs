'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const source=require('../runtime/isp-source.cjs'),audit=require('../runtime/legacy-guard-audit.cjs');
function fixture(){return {'proxy-groups':['AI','Google','YepFast-椰皮加速'].map(name=>({name,type:'select',proxies:['airport'],use:['airport-provider']})),'proxy-providers':{'airport-provider':{type:'file',path:'airport.yaml'}},proxies:[{name:'airport',type:'ss'}],rules:['DOMAIN-SUFFIX,example.com,AI','MATCH,REJECT'],dns:{enable:true,nameserver:['https://dns.example/dns-query'],'nameserver-policy':{'+.internal':'192.168.1.1'}},tun:{enable:true,'dns-hijack':['any:53']},listeners:[{name:'original',port:7890}],ipv6:true};}
function execute(text,input){const context=vm.createContext({});new vm.Script(text).runInContext(context,{timeout:500});context.input=input;new vm.Script('result=main(input)').runInContext(context,{timeout:500});return context.result;}
test('isp_2 generator preserves airport rules, DNS, TUN and user listeners; idempotent source/group additions',()=>{
 const p=source.preview({groups:['AI','Google','YepFast-椰皮加速']}),input=fixture(),before=structuredClone(input);const result=execute(p.script,input);
 assert.equal(p.appliesNetworkChanges,false);assert.equal(p.provider,'isp_2');assert.equal(p.url,'http://127.0.0.1:38324/download/isp_2');assert.ok(p.script.includes('support-x25519mlkem768'));
 for(const key of ['rules','dns','tun','listeners','ipv6','proxies'])assert.deepEqual(result[key],before[key],key);
 assert.deepEqual(result['proxy-providers']['airport-provider'],before['proxy-providers']['airport-provider']);
 for(const g of result['proxy-groups']){assert.deepEqual([...g.proxies],['airport']);assert.deepEqual([...g.use],['airport-provider','isp_2']);}
 const provider=result['proxy-providers'].isp_2;assert.deepEqual([...provider.override['override-expr']],[source.MLKEM_EXPR]);assert.equal(provider.path,'./proxy_providers/isp_2.yaml');
 assert.ok(!p.script.includes('claude-guard-exit'));assert.ok(!p.script.includes('7898'));const once=JSON.stringify(result);assert.equal(JSON.stringify(execute(p.script,result)),once);
});
test('different same-name source, missing/duplicate groups and malformed lists stop before changing config',()=>{
 const script=source.preview({groups:['AI','Google','YepFast-椰皮加速']}).script;
 for(const mutate of [c=>{c['proxy-providers'].isp_2={type:'http',url:'https://unrelated.example/sub'};},c=>c['proxy-groups'].pop(),c=>c['proxy-groups'].push({name:'AI'}),c=>{c['proxy-groups'][0].use='wrong';},c=>{c.proxies={};},c=>c.proxies.push({name:'isp_2'}),c=>c['proxy-groups'].push({name:'isp_2'})]){
  const c=fixture();mutate(c);const before=JSON.stringify(c);assert.throws(()=>execute(script,c));assert.equal(JSON.stringify(c),before);
 }
});
test('unknown settings and ambiguous/unsafe source options are rejected',()=>{
 for(const input of [{provider:'../isp'},{provider:'__proto__'},{provider:'constructor'},{provider:'DIRECT'},{url:'http://public.example/sub'},{url:'https://user:password@example.com/sub'},{url:'file:///tmp/private'},{url:'https://example.com/sub#fragment'},{groups:['AI','AI']},{groups:['']},{mlkem:'yes'},{port:38324}])assert.throws(()=>source.preview(input));
 assert.equal(source.preview({groups:[],mlkem:false,url:'https://example.com/sub'}).mlkem,false);
 assert.ok(!source.preview({mlkem:false}).script.includes('support-x25519mlkem768'));
});
test('comparison ignores object-key order but rejects additional unreviewed provider properties',()=>{
 const c=execute(source.preview().script,fixture()),value=c['proxy-providers'].isp_2;
 c['proxy-providers'].isp_2=Object.fromEntries(Object.entries(value).reverse());assert.doesNotThrow(()=>execute(source.preview().script,c));
 c['proxy-providers'].isp_2['exclude-filter']='secret-policy';assert.throws(()=>execute(source.preview().script,c),/同名/);
});
test('legacy guard audit never executes the script or returns subscription/credential text',()=>{
 const text='throw new Error("must not execute");\nfunction main(config) { config["proxy-providers"]={p:{url:"https://private.example/sub?token=VERY_SECRET"}}; config.dns={nameserver:["https://1.1.1.1/dns-query#claude-guard-exit"]}; config.listeners=[{name:"claude-guard-upstream",port:7898}]; return config; }\n// BEGIN CAC work\n';
 const report=audit.inspectText(text);assert.equal(report.readOnly,true);assert.equal(report.hasLegacyGuard,true);assert.equal(report.requiresManualMigration,true);assert.equal(report.legacyDNSReference,true);assert.equal(report.safeToAutoRemove,false);assert.deepEqual(report.cacEnvironments,['work']);assert.ok(!JSON.stringify(report).includes('VERY_SECRET'));assert.ok(!JSON.stringify(report).includes('private.example'));assert.equal(report.networkModified,false);
});
test('source-only script has no old Guard migration requirement; comment-only hits are conservatively labelled',()=>{
 const plain=audit.inspectText(source.preview().script);assert.equal(plain.hasLegacyGuard,false);assert.equal(plain.requiresManualMigration,false);
 const commented=audit.inspectText('// claude-guard-exit\nfunction main(c){return c;}');assert.equal(commented.requiresManualMigration,true);assert.match(commented.note,/注释/);
 const dns=audit.inspectText('function main(config){config.dns={enable:true};return config;}');assert.equal(dns.requiresManualMigration,false);assert.equal(dns.dnsSettings,true);
});
test('audit reads regular files only and refuses symlinks/oversized text',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-legacy-audit-'));try{const file=path.join(dir,'script.js'),link=path.join(dir,'link.js');fs.writeFileSync(file,'function main(c){return c;}');assert.equal(audit.inspectFile(file).hasLegacyGuard,false);fs.symlinkSync(file,link);assert.throws(()=>audit.inspectFile(link));assert.throws(()=>audit.inspectFile('relative.js'));assert.throws(()=>audit.inspectText('x'.repeat(4*1024*1024+1)));}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('daily ISP candidates stay available and Claude-only import is optional',()=>{const before=fixture(),result=execute(source.preview({groups:[]}).script,structuredClone(before));assert.deepEqual(result['proxy-groups'],before['proxy-groups']);assert.deepEqual(source.catalog().groups,['AI','Google','YepFast-椰皮加速']);const defaults=execute(source.preview().script,structuredClone(before));for(const g of defaults['proxy-groups'])assert.ok(g.use.includes('isp_2'));});
