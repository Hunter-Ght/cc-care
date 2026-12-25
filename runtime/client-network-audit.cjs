'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),YAML=require('./dependencies.cjs')('yaml');
const cfg=require('./config.cjs'),clients=require('./proxy-clients.cjs'),snapshots=require('./client-snapshot.cjs');
function rowFor(client,deps={}){const row=(deps.rows||clients.discover()).find(r=>r.id===clients.id(client));if(!row||row.directories.length!==1)throw Error('无法唯一确认 Clash 配置目录');return row;}
function read(file){const s=fs.lstatSync(file);if(s.isSymbolicLink()||!s.isFile()||s.size>16*1024*1024)throw Error('客户端配置文件不安全');return YAML.parse(fs.readFileSync(file,'utf8'))||{};}
function analyze(client,deps={}){
 const row=rowFor(client,deps),dir=row.directories[0],file=row.runtimeConfigFile,v=read(file),app=client==='party'?read(path.join(dir,'config.yaml')):{},groups=v['proxy-groups']||[],names=groups.map(g=>g.name);
 const dns=v.dns||{},hijack=v.tun?.['dns-hijack']||[],routes=(dns.nameserver||[]).map(url=>{try{const u=new URL(url);return {resolver:u.hostname,route:decodeURIComponent(u.hash.slice(1))||'unspecified'};}catch{return {resolver:'unknown',route:'unknown'};}});
 const findings=[];if(!hijack.includes('tcp://any:53'))findings.push({code:'tcp-dns-not-hijacked',detail:'TUN 当前只明确接管 UDP DNS，TCP 路径尚未覆盖。'});
 findings.push({code:'separate-path-acceptance',detail:'系统代理能用不能代表纯 TUN 能用。纯 TUN 需要确认 HTTP / HTTPS / SOCKS / PAC 均关闭，并核对实际 TUN 入站及浏览器。这里没有切换你的网络。'});
 if(client==='party'){
  findings.push({code:'party-system-dns-lifecycle',detail:'请分别核对系统 DNS 与内核 DNS。已研究的 Party 版本只在内核启动时自动设置系统 DNS，直接开关 TUN 可能仍使用局域网 DNS；不会仅因“自动设置 DNS”已勾选就判定接管完成。'});
  if(v.tun?.stack==='mixed')findings.push({code:'tun-stack-review',detail:'当前使用 mixed 栈。本机事故中 gvisor 是最终修复的一部分；不能据此自动替所有电脑更换协议栈，应先检查实际错误与回环。'});
  if(v.sniffer?.enable && v.sniffer?.['override-destination']!==true && v.sniffer?.sniff?.TLS?.['override-destination']!==true)findings.push({code:'stale-dns-ip-not-corrected',detail:'TLS 嗅探没有明确纠正目标地址。旧 DNS 缓存可能让 TUN 继续连接错误 IP；需要单独验证，不能靠代理出口检查代替。'});
 }
 if(client==='party')findings.push({code:'party-merge-order',detail:app.controlDns?'Party 的 DNS 覆写已开启，最终使用客户端 DNS 设置。':'Party 的 DNS 覆写已关闭，需要核对订阅及脚本提供的 DNS。'});
 for(const route of routes)if(names.includes(route.route)){const g=groups.find(x=>x.name===route.route);if(g?.use?.length||g?.type!=='select')findings.push({code:'dns-route-shared',detail:'日常 DNS 依赖包含额外来源或自动选择的分组，节点变化可能影响其他应用。'});}
 const ordinary=(v.proxies||[]).filter(p=>p&&typeof p.name==='string'&&typeof p.type==='string'&&!p['dialer-proxy']).map(p=>({name:p.name,type:p.type}));
 return {schema:1,client,readOnly:true,networkModified:false,dnsOverride:client==='party'?Boolean(app.controlDns):null,tunEnabled:Boolean(v.tun?.enable),dnsRoutes:routes,udpDNS:hijack.includes('any:53')||hijack.includes('udp://any:53'),tcpDNS:hijack.includes('tcp://any:53'),ordinaryNodes:ordinary,findings,systemDNSVerified:false,browserVerified:false,codexVerified:false,incidentResolved:false,acceptance:{systemProxy:'not-tested',pureTUN:'not-tested',combined:'not-tested',hotToggle:'not-tested',staleDNS:'not-tested'}};
}
function planParty(input,deps={}){
 const row=rowFor('party',deps),directory=row.directories[0],file=path.join(directory,'mihomo.yaml'),v=read(file),runtime=read(row.runtimeConfigFile);
 const matches=(runtime.proxies||[]).filter(p=>p.name===input.node);if(matches.length!==1||matches[0]['dialer-proxy'])throw Error('请选择机场订阅中的唯一普通节点；修复 DNS 不使用 ISP 或隐藏转发链');
 if(read(path.join(directory,'config.yaml')).controlDns!==true)throw Error('当前未开启 Party DNS 覆写；请先查看诊断，不会生成可能被客户端忽略的修复');
 const identity='cccare-daily-dns',wanted={name:identity,type:'select',proxies:[input.node]},groups=v['proxy-groups']||[];
 if(groups.some(g=>g.name===identity&&JSON.stringify(g)!==JSON.stringify(wanted)))throw Error('日常 DNS 分组名称冲突，请先核对');
 const after=structuredClone(v);after.dns={...(v.dns||{}),enable:true,nameserver:['https://1.1.1.1/dns-query#'+identity,'https://1.0.0.1/dns-query#'+identity]};
 after.tun={...(v.tun||{}),'dns-hijack':[...new Set([...(v.tun?.['dns-hijack']||[]),'any:53','tcp://any:53'])]};
 const profileFile=path.join(directory,'profile.yaml'),overridesFile=path.join(directory,'override.yaml');
 const profile=YAML.parseDocument(fs.readFileSync(profileFile,'utf8')),overrides=YAML.parseDocument(fs.readFileSync(overridesFile,'utf8'));if(profile.errors.length||overrides.errors.length)throw Error('Party 注册记录无法读取');
 const pv=profile.toJS(),ov=overrides.toJS(),index=pv.items.findIndex(i=>i.id===pv.current);if(index<0||!Array.isArray(ov.items))throw Error('Party 当前订阅无效');
 const hook='cccare_daily_dns_'+cfg.hash(pv.current).slice(0,16),scriptFile=path.join(directory,'override',hook+'.js'),marker='// CC Care daily DNS repair\n';
 const script=marker+'function main(config) { const wanted='+JSON.stringify(wanted)+'; const groups=config["proxy-groups"] || []; if (groups.some(g => g.name === wanted.name && JSON.stringify(g) !== JSON.stringify(wanted))) throw Error("Daily DNS group conflict"); config["proxy-groups"]=groups.filter(g=>g.name!==wanted.name).concat([wanted]); return config; }\n';
 const existing=ov.items.filter(i=>i.id===hook);if(existing.length&&(existing.length!==1||existing[0].global===true||!fs.readFileSync(scriptFile,'utf8').startsWith(marker)))throw Error('DNS 修复脚本归属冲突');
 if(!existing.length)overrides.addIn(['items'],{id:hook,name:'CC Care · 日常 DNS 修复',type:'local',ext:'js',global:false,updated:Date.now()});
 const linked=pv.items[index].override||[];if(!Array.isArray(linked))throw Error('Party 覆写关联无效');profile.setIn(['items',index,'override'],[...new Set([...linked,hook])]);
 const deploy=require('./deploy.cjs'),ops=[deploy.target(scriptFile,script,'file'),...[[file,YAML.stringify(after)],[profileFile,profile.toString()],[overridesFile,overrides.toString()]].map(([f,content])=>deploy.target(f,content,'client-registration',{clientAppPath:row.appPath}))];
 const checks=[file,row.runtimeConfigFile,path.join(directory,'config.yaml'),profileFile,overridesFile].map(file=>({file,hash:cfg.hash(fs.readFileSync(file))}));
 const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex'),p={schema:1,id,environment:cfg.name(input.env),client:'party',directory,checks,operations:ops.filter(o=>o.before!==o.after)};
 cfg.writeJSON(path.join(cfg.envDir(input.env),'network-repair-plans',id+'.json'),p);
 return {id,environment:input.env,node:input.node,changes:['为日常 DNS 建立只含所选机场节点的独立分组','日常 DNS 不再随 ISP／总分组切换','补齐 UDP 与 TCP 53 接管'],preservesSubscription:true,preservesOtherDNSFields:true,changesSystemDNS:false,changesDailySelection:false,requiresClientExit:true,requiresManualReload:true,networkModified:false,incidentResolved:false,warnings:['这是整个 Party 的日常 DNS 修改，需要单独验收；尚未执行。','保留已有 DNS 策略和过滤，因此仍需检查旁路解析；不能据此宣布防泄露完成。']};
}
function applyParty(env,id,deps={}){
 cfg.name(env);if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先预览 Party 修复');const file=path.join(cfg.envDir(env),'network-repair-plans',id+'.json'),p=cfg.readJSON(file);if(p.environment!==env)throw Error('修复预览不属于当前配置');const row=rowFor('party',deps);if(row.directories[0]!==p.directory)throw Error('Party 目录已改变');
 if((deps.clientRunning||require('./clash-setup.cjs').clientRunning)(row))throw Error('应用修复前请完全退出 Party；Verge 无需切换');
 for(const c of p.checks)if(cfg.hash(fs.readFileSync(c.file))!==c.hash)throw Error('Party 设置已改变，请重新预览');
 const snapshot=(deps.snapshot||snapshots.create)('party',{rows:[row]});const result=require('./deploy.cjs').apply({...p,clientSnapshot:snapshot.id});return {...result,snapshot:snapshot.id,requiresClientReopen:true,requiresManualReload:true,incidentResolved:false,systemNetworkModified:false};
}
module.exports={analyze,planParty,applyParty};
