async function publishAvailability() {
  const response = await cindy.node.request({ method: 'probe', params: {} });
  if (!response.ok) return;
  await fetch('/harnesses', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ harnesses: [{ id: 'managed-claude', ...response.result }] })
  });
}
cindy.onHostMessage(message => {
  if (message.type === 'harnesses-refresh-requested') void publishAvailability().catch(() => {});
});
void publishAvailability().catch(() => {});

const channel = new BroadcastChannel('cc-care-acp-settings');
channel.onmessage = async ({ data }) => {
  if (data?.type !== 'request' || typeof data.id !== 'string' || !['list', 'select'].includes(data.action)) return;
  let result;
  try {
    const response = await cindy.node.request({ method: data.action, params: { environment: data.environment } });
    if (response.ok) result = response.result;
  } catch {}
  channel.postMessage({ type: 'response', id: data.id, result });
};
