'use strict';
// Passive Node HTTP response observation. No request body, headers or URL is
// retained; never add a data listener or alter consumption of the vendor stream.
const errors=new Set(['invalid_request','invalid_grant','invalid_client','unauthorized_client','unsupported_grant_type','invalid_scope','access_denied','server_error','temporarily_unavailable']);
function stage(url){
 try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
 if(u.hostname==='platform.claude.com'&&u.pathname==='/v1/oauth/token')return 'token-endpoint';
 if(u.hostname==='api.anthropic.com'&&u.pathname==='/api/oauth/profile')return 'account-profile';
 }catch{}return null;
}
function category(bytes){try{const x=JSON.parse(bytes.toString('utf8')),e=typeof x.error==='string'?x.error:x.error?.type;return errors.has(e)?e:'unclassified';}catch{return 'unclassified';}}
function create(publish){
 let active=0;
 return function observe(req,url){
  const step=stage(url);if(!step||active>=8)return req;
  active++;let released=false,record=null;const release=()=>{if(!released){released=true;active--;}};
  const send=()=>{try{publish({...record});}catch{/* Diagnostics cannot fail login. */}};
  const original=req.emit;
  req.emit=function(event,...args){
   try{
    if(event==='response'&&!record){
     const res=args[0],status=res.statusCode;
     if(!Number.isInteger(status)||status<100||status>599){throw Error('Invalid diagnostic status');}
     record={stage:step,status,category:status>=400?'unclassified':'http-success',transport:'node-http'};send();
     // Compressed/oversized/non-JSON bodies remain unclassified. The vendor
     // receives original chunks; diagnostic copies are bounded and ephemeral.
     let chunks=[],size=0,eligible=status>=400&&/^application\/json(?:\s*;|$)/i.test(res.headers?.['content-type']||'')&&!res.headers?.['content-encoding'];
     const emit=res.emit;
     res.emit=function(kind,...values){
      try{
       if(kind==='data'&&eligible){const value=values[0];if(!(typeof value==='string'||Buffer.isBuffer(value))){eligible=false;chunks=[];}else{const n=Buffer.byteLength(value);size+=n;if(size>8192){eligible=false;chunks=[];}else chunks.push(Buffer.from(value));}}
       if(['end','error','aborted','close'].includes(kind)){
        if(kind==='end'&&eligible){record.category=category(Buffer.concat(chunks));send();}
        eligible=false;chunks=[];release();
       }
      }catch{eligible=false;chunks=[];release();}
      return Reflect.apply(emit,this,[kind,...values]);
     };
    }
    if(event==='error'||event==='close'&&!record)release();
   }catch{release();}
   return Reflect.apply(original,this,[event,...args]);
  };
  return req;
 };
}
module.exports={stage,category,create};
