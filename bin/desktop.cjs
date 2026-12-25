#!/usr/bin/env node
'use strict';
const {main,redact}=require('../runtime/desktop.cjs');
if(require.main===module)main(...process.argv.slice(2)).then(v=>process.stdout.write(JSON.stringify(v,null,2)+'\n')).catch(e=>{process.stderr.write(JSON.stringify({error:redact(e.message)})+'\n');process.exitCode=1;});
module.exports={main};
