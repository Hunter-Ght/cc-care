'use strict';
// Keep the explicitly unshipped OAuth diagnostic candidate out of App releases.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(process.argv[2]),hook=path.join(root,'runtime/privacy-hook.cjs'),privacy=path.join(root,'runtime/privacy.cjs');
let s=fs.readFileSync(hook,'utf8');
const block=`const observeOAuth = require('./oauth-diagnostics.cjs').create(event => {
  const entry = { ...event, observedAt: new Date().toISOString() };
  report.oauthDiagnostics = [...(report.oauthDiagnostics || []), entry].slice(-8);
  if (writeReport && event.status >= 400) require('./config.cjs').writeJSON(writeReport + '.oauth.json', { schema: 1, events: report.oauthDiagnostics });
  save();
});
`;
if(s.includes('observeOAuth')){if(!s.includes(block)||!s.includes('return observeOAuth(request.call(mod, input, ...args), target(input, args[0], secure));'))throw Error('Unreviewed OAuth candidate; refusing release');s=s.replace(block,'').replace('return observeOAuth(request.call(mod, input, ...args), target(input, args[0], secure));','return request.call(mod, input, ...args);');}
if(/observeOAuth|oauth-diagnostics/.test(s))throw Error('Unreviewed OAuth hook remains');fs.writeFileSync(hook,s);
s=fs.readFileSync(privacy,'utf8').replace("'oauth-diagnostics.cjs', ",'');if(s.includes('oauth-diagnostics'))throw Error('Unreviewed OAuth privacy manifest');fs.writeFileSync(privacy,s);fs.rmSync(path.join(root,'runtime/oauth-diagnostics.cjs'),{force:true});
