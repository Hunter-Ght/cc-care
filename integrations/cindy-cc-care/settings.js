'use strict';
const zh = navigator.language.toLowerCase().startsWith('zh');
document.documentElement.lang = zh ? 'zh-CN' : 'en';
const strings = zh ? {
  label: '新任务使用的 CC Care 环境', auto: '自动使用唯一运行中的环境', save: '保存', refresh: '刷新',
  hint: '此设置用于新任务。准备好后，在 Cindy 新建本机任务，从聊天框下方的模型菜单选「CC Care · Claude」及所需模型。',
  offline: '未启动保护', missing: '已选环境当前不可用', done: '已保存，适用于新任务。',
  setup: '请先在 CC Care 完成隔离环境设置。',
  choose: '有多个环境正在运行，请选定一个并保存。',
  protection: '请在 CC Care 启动目标环境的保护并等出口检查通过，然后刷新。',
  login: '保护已就绪。请在 CC Care 登录目标环境的 Claude 账号，然后刷新。',
  ready: '保护已就绪，已检测到本地 Claude 登录。模型权限以该账号为准。',
  error: '无法读取或保存。请检查 CC Care 是否已安装支持 ACP 的版本，然后刷新。'
} : {
  label: 'CC Care environment for new tasks', auto: 'Use the only running environment', save: 'Save', refresh: 'Refresh',
  hint: 'This applies to new tasks. In a new local task, choose a model under CC Care · Claude in the picker below the chat box.',
  offline: 'protection stopped', missing: 'Selected environment is unavailable', done: 'Saved for new tasks.',
  setup: 'Set up an isolated environment in CC Care first.',
  choose: 'More than one environment is running. Select one and save it.',
  protection: 'Start protection in CC Care, wait for the exit check, and refresh.',
  login: 'Protection is ready. Sign in to Claude in CC Care, then refresh.',
  ready: 'Protection is ready and a local Claude sign-in was found. Model access depends on the account.',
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
  const guidance = {
    setup: strings.setup, 'choose-environment': strings.choose, protection: strings.protection,
    login: strings.login, ready: strings.ready, unavailable: strings.missing
  }[result.readiness] ?? (result.environments.length ? '' : strings.setup);
  const target = result.environments.find(env => env.environment === result.target);
  status.textContent = [saved ? strings.done : '', target ? target.label + ' · ' + guidance : guidance]
    .filter(Boolean).join(' ');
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
