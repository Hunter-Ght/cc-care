'use strict';
const YAML=require('./dependencies.cjs')('yaml');
function vmess(value,index,decode){
 let name='VMess 节点 '+(index+1);
 try{
  const text=decode(value.slice('vmess://'.length));const doc=YAML.parseDocument(text);if(doc.errors.length||doc.warnings.length||!text.trim().startsWith('{'))throw Error();const v=doc.toJS({maxAliasCount:0});
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['v','ps','add','port','id','aid','scy','net','type','host','path','tls','sni','alpn','fp','ed','eh'].includes(k)))throw Error();
  if(v.ps!==undefined){if(typeof v.ps!=='string')throw Error();name=v.ps;}
  if(v.v!==undefined&&!['2',2].includes(v.v)||v.type!==undefined&&!['','none'].includes(v.type)||v.aid!==undefined&&!/^\d{1,5}$/.test(String(v.aid)))throw Error();
  for(const k of ['add','id','net','tls','sni','host','path','scy','alpn','fp'])if(v[k]!==undefined&&typeof v[k]!=='string')throw Error();
  if(!/^[0-9]{1,5}$/.test(String(v.port)))throw Error();
  const n={name,type:'vmess',server:v.add,port:Number(v.port),uuid:v.id,alterId:Number(v.aid||0),cipher:v.scy||'auto',network:v.net||'tcp',tls:v.tls==='tls'};
  if(v.tls!==undefined&&!['','tls'].includes(v.tls))throw Error();
  if(v.sni)n.servername=v.sni;
  if(v.alpn)n.alpn=v.alpn.split(',');if(v.fp)n['client-fingerprint']=v.fp;
  if(n.network==='ws')n['ws-opts']=require('./node-transports.cjs').websocket(v.path,v.host,v.ed===undefined?undefined:String(v.ed),v.eh);
  else if(n.network==='grpc'){if(v.host||v.ed!==undefined||v.eh!==undefined)throw Error();n['grpc-opts']={'grpc-service-name':v.path||''};}
  else if(v.host||v.path||v.ed!==undefined||v.eh!==undefined)throw Error();
  return n;
 }catch{return {name,type:'unsupported','cccare-import-error':'vmess-format'};}
}
// ssr://base64(server:port:protocol:method:obfs:base64(password)/?obfsparam=&protoparam=&remarks=)
function ssr(value,index,decode){
 let name='SSR 节点 '+(index+1);
 try{
  const text=decode(value.slice('ssr://'.length)),[main,query='']=text.split('/?'),parts=main.split(':');if(parts.length<6)throw Error();
  const [password,obfs,cipher,protocol]=[parts.pop(),parts.pop(),parts.pop(),parts.pop()],port=parts.pop(),server=parts.join(':');
  const params=new URLSearchParams(query),field=k=>params.has(k)?decode(params.get(k)):undefined;
  if([...params.keys()].some(k=>!['obfsparam','protoparam','remarks','group','udpport','uot'].includes(k))||!/^\d{1,5}$/.test(port))throw Error();
  const remarks=field('remarks');if(remarks)name=remarks;
  const n={name,type:'ssr',server,port:Number(port),cipher,password:decode(password),obfs,protocol};
  const obfsParam=field('obfsparam'),protocolParam=field('protoparam');if(obfsParam)n['obfs-param']=obfsParam;if(protocolParam)n['protocol-param']=protocolParam;
  return n;
 }catch{return {name,type:'unsupported'};}
}
// SIP002 plugin parameter, for example "obfs-local;obfs=http;obfs-host=example.com".
function ssPlugin(text){
 const [plugin,...items]=String(text).split(';'),o={};
 for(const item of items){const i=item.indexOf('=');const k=i<0?item:item.slice(0,i);if(!k||Object.hasOwn(o,k))throw Error();o[k]=i<0?true:item.slice(i+1);}
 const only=keys=>{if(Object.keys(o).some(k=>!keys.includes(k)))throw Error();};
 if(['obfs-local','simple-obfs'].includes(plugin)){only(['obfs','obfs-host']);if(!['http','tls'].includes(o.obfs))throw Error();return {plugin:'obfs','plugin-opts':{mode:o.obfs,...(o['obfs-host']?{host:o['obfs-host']}:{})}};}
 if(plugin==='v2ray-plugin'){only(['mode','tls','host','path','mux']);if(o.mode!==undefined&&o.mode!=='websocket')throw Error();return {plugin:'v2ray-plugin','plugin-opts':{mode:'websocket',...(o.tls?{tls:true}:{}),...(o.host?{host:o.host}:{}),...(o.path?{path:o.path}:{}),...(o.mux!==undefined?{mux:o.mux!=='0'&&o.mux!=='false'}:{})}};}
 if(plugin==='shadow-tls'){only(['host','password','version']);return {plugin:'shadow-tls','plugin-opts':{host:o.host,...(o.password?{password:o.password}:{}),...(o.version?{version:Number(o.version)}:{})}};}
 throw Error();
}
module.exports={vmess,ssr,ssPlugin};
