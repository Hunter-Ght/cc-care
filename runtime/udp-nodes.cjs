'use strict';
// Outer QUIC transport only. Guard and application inlets remain TCP CONNECT.
// Field policy is shared with every other protocol in node-policy.cjs.
const isUDP=value=>['hysteria2','tuic'].includes(value?.type);
function validate(value){if(!isUDP(value))throw Error('请选择已适配的 UDP 节点协议');return require('./node-policy.cjs').validate(value);}
module.exports={isUDP,validate};
