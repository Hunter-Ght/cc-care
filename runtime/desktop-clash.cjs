'use strict';
function association(directories,client='verge'){return require('./proxy-clients.cjs').association(client,directories);}
module.exports={association};
