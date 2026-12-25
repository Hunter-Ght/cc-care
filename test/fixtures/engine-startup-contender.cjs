'use strict';
const path=require('path'),cfg=require('../../runtime/config.cjs'),engine=require('../../runtime/private-engine.cjs');const c={name:'startup',controller:{socketPath:path.join(cfg.envDir('startup'),'private-engine/control.sock')}};
try{const lease=engine.startupLock(c);process.send({acquired:true,recovered:lease.recovered});process.on('message',()=>{lease.release();process.exit(0);});}catch(e){process.send({acquired:false,code:e.code},()=>process.exit(0));}
