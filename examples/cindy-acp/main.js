'use strict';
async function refresh() {
  try {
    const response = await cindy.node.request({method: 'detect', params: {}, timeoutMs: 5000});
    if (!response?.ok || typeof response.result?.available !== 'boolean') return;
    const { available, reason, message } = response.result;
    const item = { id: 'cc-care', available };
    if (!available) Object.assign(item, {reason, message});
    // Do not invent models, capabilities, quota, remote/workspace/account support.
    await fetch('/harnesses', {method:'PUT', body:JSON.stringify({harnesses:[item]})});
  } catch {
    // No positive availability claim when the worker or endpoint fails.
  }
}
refresh();
if (typeof cindy.onHostMessage === 'function') {
  cindy.onHostMessage(message => {
    if (message?.type === 'harnesses-refresh-requested') refresh();
  });
}
