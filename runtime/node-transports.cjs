'use strict';
// Share-link transport helpers. Field policy lives in node-policy.cjs.
// Link options are explicit. Do not discard an unimplemented parameter.
function websocket(path,host,ed,eh){
 const w={path:path||'/',...(host?{headers:{Host:host}}:{})};
 if(ed!==undefined){if(!/^\d{1,5}$/.test(ed))throw Error('Invalid early data');w['max-early-data']=Number(ed);}
 if(eh!==undefined)w['early-data-header-name']=eh;
 return w;
}
module.exports={websocket};
