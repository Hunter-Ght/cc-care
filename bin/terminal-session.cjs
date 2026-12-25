#!/usr/bin/env node
'use strict';
async function main(args=process.argv.slice(2)){
 if(args.length!==4||args[0]!=='--request'||args[2]!=='--digest')throw Error('Invalid project terminal arguments');
 return require('../runtime/desktop-terminal.cjs').execute(args[1],args[3]);
}
if(require.main===module)main().then(r=>{process.exitCode=r.exitCode;}).catch(e=>{
 // Request receipts contain status only. Errors never contain an authorization
 // URL or credential values; the chosen executable handles the interactive UI.
 process.stderr.write('CAC 未能启动 Claude：'+require('../runtime/desktop-terminal.cjs').errorText(e)+'\n请回到 CAC 检查当前配置，然后重新打开命令行。\n');process.exitCode=1;
});
module.exports={main};
