'use strict';
const tls=require('node:tls');
// The single source of TLS trust for every HTTPS request CC Care itself makes.
// Mihomo (Go) and Clash verify with the Mac's keychain; Node only knows its own
// bundled list. Each request therefore supplements Node's roots with the Mac's
// trusted roots, scoped to that connection. Never change global TLS defaults,
// install or export certificates, disable verification, fetch AIA issuers or
// retry over another network.
//
// Scopes:
//  'download' (subscription, vendor files, node-address DNS): bundled + macOS.
//             An explicit list keeps NODE_EXTRA_CA_CERTS out of these.
//  'check'    (exit, region, service, upstream checks): Node's configured
//             default trust + bundled + macOS.
const SCOPES={download:['bundled','system'],check:['default','bundled','system']};
const UNAVAILABLE='无法读取连接检查所需的信任证书。请更新 CC Care，并检查 Mac 的系统证书与日期；没有跳过 HTTPS 校验。';
function options(deps={},{scope='check',message=UNAVAILABLE,code='CC_TLS_TRUST_UNAVAILABLE'}={}){
 try{
  const kinds=SCOPES[scope];if(!kinds)throw Error();
  const get=deps.getCACertificates||tls.getCACertificates;
  if(typeof get!=='function')throw Error();
  const darwin=(deps.platform||process.platform)==='darwin',lists=kinds.map(k=>k==='system'&&!darwin?[]:get(k));
  if(lists.some(a=>!Array.isArray(a))||!lists[kinds.indexOf('bundled')].length)throw Error();
  const ca=[...new Set(lists.flat())];
  if(ca.length>10000||ca.some(c=>typeof c!=='string'||!c.startsWith('-----BEGIN CERTIFICATE-----')||c.length>65536)||ca.reduce((n,c)=>n+c.length,0)>16*1024*1024)throw Error();
  return {ca,rejectUnauthorized:true,checkServerIdentity:tls.checkServerIdentity,minVersion:'TLSv1.2'};
 }catch{throw Object.assign(Error(message),{code});}
}
const CODES=new Set(['UNABLE_TO_GET_ISSUER_CERT_LOCALLY','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','ERR_TLS_CERT_ALTNAME_INVALID','CERT_REJECTED','CERT_UNTRUSTED','CERT_SIGNATURE_FAILURE']);
function isCertificateError(error){return CODES.has(error?.code)||CODES.has(error?.tlsCode);}
const STAGES={exit:'出口检查网站',region:'时区查询网站',upstream:'代理入口',service:'服务检查网站',resolver:'节点地址查询服务',subscription:'订阅服务器',download:'下载服务器'};
// A certificate failure of a checking or lookup service is not evidence about
// the node or the VPS. Say which service failed and stop; never log the
// certificate, credentials or URL parameters.
function failure(error,purpose,host){
 if(!CODES.has(error?.code))return error;
 const stage=STAGES[purpose]||'连接检查网站';
 const safe=typeof host==='string'&&/^[a-zA-Z0-9.:[\]-]{1,253}$/.test(host)?host:'目标网站';
 return Object.assign(Error(`${stage} ${safe} 的 HTTPS 证书校验未通过（${error.code}）。请检查 Mac 日期和当前网络的证书设置；这不等于 VPS 被封，不需要重新导入订阅。`),{code:'CC_TLS_CERTIFICATE',tlsCode:error.code,tlsStage:purpose});
}
module.exports={options,failure,isCertificateError,CODES,SCOPES};
