'use strict';
// Disposable, credential-free GUI fixtures only. Never use for real user sessions.
function credentialFlags(platform=process.platform){return platform==='darwin'?['--use-mock-keychain']:platform==='linux'?['--password-store=basic']:[];}
module.exports={credentialFlags};
