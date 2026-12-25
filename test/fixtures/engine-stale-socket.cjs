'use strict';
const fs=require('fs'),net=require('net');const server=net.createServer(s=>s.destroy());server.listen(process.argv[2],()=>{fs.chmodSync(process.argv[2],0o600);process.send('ready');});
