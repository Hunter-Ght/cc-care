'use strict';
const zh = navigator.language.toLowerCase().startsWith('zh');
document.documentElement.lang = zh ? 'zh-CN' : 'en';
const strings = zh ? {
  label: '新任务使用的 CC Care 环境', auto: '自动使用唯一运行中的环境', save: '保存', refresh: '刷新',
  hint: '这个选择只用于新任务。请先在 CC Care 登录并启动目标环境的保护。',
  offline: '未启动保护', missing: '已选环境当前不可用', done: '已保存，适用于新任务。',
  empty: '还没有配置好的隔离环境，请先在 CC Care 中完成设置。',
  error: '无法读取或保存。请检查 CC Care 是否已安装支持 ACP 的版本，然后刷新。'
} : {
  label: 'CC Care environment for new tasks', auto: 'Use the only running environment', save: 'Save', refresh: 'Refresh',
  hint: 'This applies to new tasks. Sign in and start protection in CC Care first.',
  offline: 'protection stopped', missing: 'Selected environment is unavailable', done: 'Saved for new tasks.',
  empty: 'Set up an isolated environment in CC Care first.',
  error: 'Could not load or save. Install a CC Care build with ACP support, then refresh.'
};
const select = document.querySelector('#environment');
const save = document.querySelector('#save');
const refresh = document.querySelector('#refresh');
const status = document.querySelector('#status');
document.querySelector('label').textContent = strings.label;
document.querySelector('#hint').textContent = strings.hint;
save.textContent = strings.save;
refresh.textContent = strings.refresh;

const channel = new BroadcastChannel('cc-care-acp-settings');
let pending;
function complete(result) {
  clearTimeout(pending.timer);
  const saved = pending.action === 'select';
  pending = undefined;
  refresh.disabled = false;
  if (!result || !Array.isArray(result.environments)) {
    status.textContent = strings.error;
    return;
  }
  select.replaceChildren(new Option(strings.auto, ''));
  const selected = result.selected || '';
  for (const env of result.environments) {
    select.add(new Option(env.active ? env.label : env.label + ' · ' + strings.offline, env.environment));
  }
  if (selected && !result.environments.some(env => env.environment === selected)) {
    const missing = new Option(strings.missing, selected);
    missing.disabled = true;
    select.add(missing);
  }
  select.value = selected;
  select.disabled = false;
  save.disabled = selected !== '' && select.selectedOptions[0]?.disabled;
  status.textContent = saved ? strings.done : (result.environments.length ? '' : strings.empty);
}
channel.onmessage = ({ data }) => {
  if (data?.type === 'response' && data.id === pending?.id) complete(data.result);
};
function request(action, environment) {
  if (pending) return;
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('-');
  pending = { id, action, timer: setTimeout(() => complete(), 8000) };
  refresh.disabled = select.disabled = save.disabled = true;
  status.textContent = '';
  channel.postMessage({ type: 'request', id, action, environment });
}
select.onchange = () => { save.disabled = Boolean(select.selectedOptions[0]?.disabled); };
refresh.onclick = () => request('list');
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  if (!save.disabled) request('select', select.value || null);
};
request('list');
