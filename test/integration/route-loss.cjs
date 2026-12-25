'use strict';
const assert=require('node:assert/strict');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// A failed measurement can retain an existing fresh permit. That never proves
// the dead route usable: fresh requests must fail, and expiry cannot be extended.
async function assertRouteLost(g,url,tunnel){
 // Drain a poll that may have started before the fixture was stopped, then
 // force a new validation against the unavailable route.
 await g.check();
 const expiresAt=g.state.expiresAt;
 await g.check();
 if(g.state.state==='ready'){
  assert.equal(g.state.lastValidationFailure?.retainedFreshPermit,true,'Only a retained fresh permit may remain ready after a failed probe');
  assert.equal(g.state.expiresAt,expiresAt,'A failed probe must not renew the permit');
 }
 await assert.rejects(tunnel(url,'trace.test',443,500),'A dead route must not accept a new tunnel');
 if(g.state.state==='ready'){
  await pause(Math.max(0,expiresAt-Date.now()+30));
  await g.check();
 }
 assert.equal(g.state.state,'blocked','An unavailable route must block by permit expiry');
}
module.exports={assertRouteLost};
