'use strict';
// Release-reviewed macOS arm64 programs. This is not the Marketplace latest feed.
const builtinRecommended='2.1.321',platform='darwin-arm64';
const supported = {
  '2.1.296': ['1ce72af34e8df9d4545a645d5d0d7f225dfad54b88f93fe9b7942416a3f32353', '8c2a97a4fdf63298bade929c7832942a91662d1a25a463fabad1a205f226eb0b', '1ed9119850f56dd0a2307b75543c160ce027db45e2a1d2208082796241051539', '1c5ef58da292fcc462f61b56afd36681564e7dc2fc82cd32edd7cf189ca5ee2e'],
  '2.1.304': ['479ba61072e8fd951f891fba6585d7331077d267f0b0bd14e9fb8d808b006aa7', 'f2393017167609d6bf282f5ce5a266cb82922f78633fce05fb57d623f2f59c90', '90995ab2ff5a51593743b708f3b38f0e05f9623ae612b468d7255ef18702722c', '4e924f055009757f04ef2fa79a9b342b062496c91ffc3e01e75a3bdacce86f71']
};
// Official Microsoft Marketplace VSIX manifest before Code adds installation
// metadata. Every executable/webview file still uses the exact studied hashes.
const marketplaceManifests = {
  '2.1.304': '87e5514d06d08b6fae524b359a473d8cf0a192043fd1be3ceaade77b88056fcb'
};

supported['2.1.314']=['927fe02283d2f6c9c9ecfb25413711b7c391eda6bec0c5ca33a1ff5dc6b85e6e','99bd49d7c0305236d246f9caf44a7d41f44170bf5e8a21b99ac5f25b01797745','ef7910d63f3a0ae3e9bbf5d238c73c19fab8704363d7a07edab2157f10611e6d','712956cabcff4c4090cffb5b6dd1b2ba9904a1f552e4c59d16f3947655633aa3'];
marketplaceManifests['2.1.314']='02caa5f70358d1294867ca98d65a108eba83a05a1d2096ed24e7a2e18d577c3a';
// 2.1.321 was reviewed from the Marketplace package only, so its manifest pin is
// the Marketplace package.json in both slots.
supported['2.1.321']=['e1940637cb94e7a5f7b401073004067c31901ab60444bd45674f82df0ddbac74','e183aaac0b22ee77406ac0e26900a8900857637c64151a64e4be827c5bc917be','54623748c31667e3958f2989bf976252d5268b6a051ea93e015dd7b44bc14f1b','d060d28df6bee63b48be7ec95a9fceb18df61c26e134cd8c5bc117080b4d53cd'];
marketplaceManifests['2.1.321']='e183aaac0b22ee77406ac0e26900a8900857637c64151a64e4be827c5bc917be';
const native=({
 c9b5341637becbd423ddffc5b254afb645682a3868cb708bbc6cc0e7bb419937:'2.1.296',
 b9ac5374839f14abf3f1f45610637c332b5daee5ce0d1634726cef87aab78e6a:'2.1.304',
 '21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed':'2.1.314',
 abc9feeeca8091d51b623291e044cf0528c2f6b74e0c1d6ef671d52c73f7cd3c:'2.1.321'
});
const archives={
 '2.1.304':{sha256:'5786f03ae731f42e6dfa756188a7c9b56ea64cfe3a992e25e35289f8cde537a9',archiveBytes:125077706,binarySHA256:'b9ac5374839f14abf3f1f45610637c332b5daee5ce0d1634726cef87aab78e6a',treeHash:'999a50c177533724f292518445b541a2bd2cd7857bf6acfdf0c57621545cef0f'},
 '2.1.314':{sha256:'c1017ec0339e60b3eb762c4497d6448a9d0b3d6d0cbb09f86264bc219e73e6f4',archiveBytes:128975065,binarySHA256:'21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed',treeHash:'c02433771d3f7f4fdc8232b39be37e2cca14c44e3bed689e7770d4921d478a20'},
 '2.1.321':{sha256:'95867ab3917348177a4322b364cee3833e03c7c3c90f825acfe540aa50f8700a',archiveBytes:152279237,binarySHA256:'abc9feeeca8091d51b623291e044cf0528c2f6b74e0c1d6ef671d52c73f7cd3c',treeHash:'70fdc08ef6087043e92ad0d0c66596a3022f6b9bc4e0e83143f5f7716c646d75'}
};
// Container-only plugin interfaces (0.36.34). From 2.1.340 the bundled macOS
// binary no longer loads CC Care's preload, so these versions are never used
// natively: only their VSCode interface runs in the dedicated window, while
// Claude itself runs in the environment's isolated container
// (strict-container, launch.run). They are pinned like any download, are not in
// `supported` (native pairing, account versions, privacy verification) and are
// refused for native-backend environments by vscode.prepare/inspect.
// files: extension.js, package.json, webview/index.js, webview/index.css, start.js.
// binarySHA256 is the bundled macOS binary, checked against Anthropic's release
// manifest when pinned; it is hashed, never executed.
const containerPanel={
 // Marketplace darwin-arm64 VSIX (served gzip-wrapped; sha256/archiveBytes are of the
 // decoded zip). binarySHA256 equals Anthropic's 2.1.354 manifest checksum for
 // darwin-arm64 and the program is signed by Team ID Q6L2SF6YDW; it is never run.
 // containerCli pins the same release for Linux.
 '2.1.354':{sha256:'91ea0902efed4e5c8d64323535d90a030a2e63e1775b73d6d8b377c0c80587be',archiveBytes:175756097,binarySHA256:'249230c523fc20284f09e5f944511769cc4662a0e5799b37dbe545bd8d887618',treeHash:'f0bfc841f84ce90eb90ca3bdfb488989024166a2255e0b967a5b735fe3186a52',
  files:['6af79582dcf2b1d27ed5912a9abae9a0e6d746ca1e7151c06e0b19b70ee72a8f','36f00a5e49b8b8451ba45469c33dbfa2b9e730c36b89e1347449f73cf7ad70b2','d9bf75bb1ce6f984406a4c4f6b4d87fac9939748c10ea5b98a3f06318025ce92','46ed9c08888b4640e13e20cb85f4860f8fd5c20e24b7ffa9adf3a466a47317ba','f82da5c40a155e6f8d3408cd0eb17e4e25b53474e4e0beab422e654f5a3265c8']},
};
// Reviewed Linux Claude programs for the isolated container (container-cli.cjs),
// kept outside the image. sha256 is the official release manifest checksum of
// <version>/<platform>/claude. A platform without a reviewed value is absent.
const containerCli={
 '2.1.354':{'linux-arm64':{sha256:'55193c39ec51dd1c4629b69717761f1ce4ff2fa1f119f8d9d99e5a23c27546ef'}}
};
const builtin=Object.freeze(Object.keys(supported));
// Versions approved by the in-app review (runtime/program-review.cjs). A record
// only adds a version the built-in catalog lacks, is bound to this exact core,
// and must be a private regular file. A candidate is read only by the review's
// own verifier processes, which name its absolute path explicitly.
const strip=new Set(),reviewed=[];let candidateVersion=null;
// An older/partial approval must not bypass a newly required verifier.
const requiredReviewChecks=Object.freeze(['signature','release-manifest','manifest','vscode-api','webview','keychain','settings','process','environment','native-privacy','offline-files','extension-contract','account-namespace','browser-handoff','native-region','version-roundtrip','vscode-panel']);
function reviewRecord(file,state){
 try{
  const fs=require('node:fs'),path=require('node:path');
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(require('./platform/posix.cjs').mode(st)&0o077)||(process.getuid&&st.uid!==require('./platform/posix.cjs').uid())||st.size>65536)return null;
  const r=JSON.parse(fs.readFileSync(file,'utf8')),hex=/^[a-f0-9]{64}$/;
  if(r.schema!==1||r.state!==state||r.platform!==platform||path.basename(file)!==r.version+'.json'||!/^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(r.version)||Object.hasOwn(supported,r.version))return null;
  if(r.core!==require('../package.json').version)return null;
  const p=r.pins;if(!p||!Array.isArray(p.files)||p.files.length!==4||!p.files.every(h=>hex.test(h))||![p.treeHash,p.binarySHA256,p.archiveSHA256].every(h=>hex.test(h))||!Number.isSafeInteger(p.archiveBytes)||p.archiveBytes<1||p.archiveBytes>400*1024*1024)return null;
  if(!Array.isArray(r.strip)||!r.strip.every(n=>typeof n==='string'&&/^(?:CLAUDE|ANTHROPIC)_[A-Z0-9_]{2,80}$/.test(n)))return null;
  if(!Array.isArray(r.checks)||!r.checks.length||!r.checks.every(c=>c&&c.passed===true))return null;
  const ids=new Set(r.checks.map(c=>c.id));
  if(ids.size!==r.checks.length)return null;
  // A candidate has passed static checks only; it is visible exclusively to
  // verifier children. Ordinary approvals require every dynamic check as well.
  const required=state==='approved'?requiredReviewChecks:requiredReviewChecks.slice(0,9);
  if(!required.every(id=>ids.has(id)))return null;
  return r;
 }catch{return null;}
}
function addReviewed(r){
 supported[r.version]=Object.freeze([...r.pins.files]);marketplaceManifests[r.version]=r.pins.files[1];native[r.pins.binarySHA256]=r.version;
 archives[r.version]={sha256:r.pins.archiveSHA256,archiveBytes:r.pins.archiveBytes,binarySHA256:r.pins.binarySHA256,treeHash:r.pins.treeHash};
 for(const n of r.strip)strip.add(n);reviewed.push(r.version);
}
(()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const dir=path.join(path.resolve(process.env.CAC_HOME||path.join(os.homedir(),'.cac')),'software','claude-code','reviews');
 let names=[];try{names=fs.readdirSync(dir).filter(f=>/^\d+\.\d+\.\d+\.json$/.test(f)).slice(0,64);}catch{}
 for(const f of names){const r=reviewRecord(path.join(dir,f),'approved');if(r)addReviewed(r);}
 const candidate=process.env.CAC_PROGRAM_REVIEW_CANDIDATE;
 if(candidate&&path.isAbsolute(candidate)&&/\/software\/claude-code\/reviews\/\d+\.\d+\.\d+\.json$/.test(candidate)){const r=reviewRecord(candidate,'candidate');if(r&&!reviewed.includes(r.version)){addReviewed(r);candidateVersion=r.version;}}
})();
const order=v=>v.split('.').map(Number),later=(a,b)=>{const x=order(a),y=order(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return false;};
// A candidate is never recommended; approved reviews may be newer than the built-in pick.
const recommended=reviewed.filter(v=>v!==candidateVersion).reduce((a,v)=>later(v,a)?v:a,builtinRecommended);
function descriptor(version=recommended){
 if(Object.hasOwn(containerPanel,version)){const p=containerPanel[version];return {sha256:p.sha256,archiveBytes:p.archiveBytes,binarySHA256:p.binarySHA256,treeHash:p.treeHash,version,platform,containerOnly:true,source:officialURLs(version)[0],allowedURLs:officialURLs(version)};}
 if(!Object.hasOwn(archives,version))throw Error('这个版本尚未提供已验证的下载，请更新 CC Care 查看可用版本');
 return {...archives[version],version,platform,source:officialURLs(version)[0],allowedURLs:officialURLs(version)};
}
const containerPanelRecommended=Object.keys(containerPanel).reduce((a,v)=>a===null||later(v,a)?v:a,null);
function officialURLsFor(version, targetPlatform = platform) {
  return [
    `https://marketplace.visualstudio.com/_apis/public/gallery/publishers/anthropic/vsextensions/claude-code/${version}/vspackage?targetPlatform=${targetPlatform}`,
    `https://anthropic.gallery.vsassets.io/_apis/public/gallery/publisher/anthropic/extension/claude-code/${version}/assetbyname/Microsoft.VisualStudio.Services.VSIXPackage?targetPlatform=${targetPlatform}`
  ];
}
function officialURLs(version){return officialURLsFor(version, process.platform === 'win32' ? 'win32-x64' : platform);}
// Download target for a release that has not been reviewed yet: same two official
// URLs, no pins. Only program-review uses it, and nothing it fetches is trusted
// until every check passes.
function unreviewedDescriptor(version){if(!/^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(version))throw Error('Claude Code 版本号格式无效');return {version,platform,sha256:null,archiveBytes:null,source:officialURLs(version)[0],allowedURLs:officialURLs(version)};}
Object.values(containerPanel).forEach(p=>{Object.freeze(p.files);Object.freeze(p);});Object.freeze(containerPanel);
Object.values(containerCli).forEach(a=>{Object.values(a).forEach(Object.freeze);Object.freeze(a);});Object.freeze(containerCli);
Object.values(supported).forEach(Object.freeze);Object.freeze(supported);Object.freeze(marketplaceManifests);Object.freeze(native);Object.freeze(archives);
module.exports={containerCli,containerPanel,containerPanelRecommended,containerPanelVersions:Object.freeze(Object.keys(containerPanel)),accountVersions:Object.freeze(['2.1.304','2.1.314','2.1.321',...reviewed]),recommended,builtinRecommended,builtin,reviewed:Object.freeze(reviewed.filter(v=>v!==candidateVersion)),strip:Object.freeze([...strip]),platform,supported,marketplaceManifests,native,descriptor,unreviewedDescriptor,officialURLsFor,requiredReviewChecks,versions:Object.freeze(Object.keys(supported)),downloadable:Object.freeze(Object.keys(archives))};
