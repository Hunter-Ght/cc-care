'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),out=path.join(root,'dist'),version='0.37.17';
function walk(folder) {return fs.readdirSync(path.join(root,folder),{withFileTypes:true}).filter(e=>!e.name.startsWith('._')&&!e.name.startsWith('.dev.vars')&&!e.name.startsWith('.env')&&!['.DS_Store','node_modules','.git','dist','.wrangler'].includes(e.name)).flatMap(e=>{const p=path.join(folder,e.name);if(p===path.join('macos','原型')||p===path.join('vendor','mihomo-convert','.build'))return [];if(e.isSymbolicLink())throw Error('Unexpected source symlink');return e.isDirectory()?walk(p):[p];});}
const files=['macos','runtime','bin','scripts','server','src','test','evidence','examples','vendor','docs','legacy'].flatMap(walk).concat(fs.readdirSync(root).filter(n=>n.endsWith('.md')||['package.json','npm-shrinkwrap.json','LICENSE','cac','cac-legacy','cac.ps1','cac.cmd','cac-dns-guard.js','build.sh','install.sh','.gitignore'].includes(n)));
for(const file of files)if(/\.vsix$/i.test(file)||file.split(path.sep).includes('native-binary')||path.basename(file)==='extension.vsixmanifest')throw Error('Vendor plugin payload must not be redistributed in the source archive: '+file);
fs.mkdirSync(out,{recursive:true});const list=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'cac-source-list-')),'files');
// CC Care is proprietary: this archive is an internal backup, never a public download.
const name=`CC-Care-${version}-internal-source.tgz`;
try {fs.writeFileSync(list,files.join('\0')+'\0');execFileSync('/usr/bin/tar',['-czf',path.join(out,name),'--null','-T',list],{cwd:root,stdio:'pipe',env:{...process.env,COPYFILE_DISABLE:'1'}});}finally{fs.rmSync(path.dirname(list),{recursive:true,force:true});}
const digest=crypto.createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex');fs.writeFileSync(path.join(out,name+'.sha256'),digest+'  '+name+'\n');
console.log(JSON.stringify({archive:name,files:files.length,sha256:digest,includesUserData:false,internalOnly:true},null,2));
console.error('内部源码备份：包含专有代码，不要公开分发。');
