'use strict';
// Version review only. No fallback to unsandboxed execution, even for --help.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const hash = data => createHash('sha256').update(data).digest('hex');
function check(ok, message) { if (!ok) throw Error(message); }
function lines(file) {
  const st = fs.lstatSync(file);
  check(st.isFile() && st.nlink === 1 && st.size > 0 && st.size < 8e6, '记录文件异常');
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}
function events(config) {
  const folder = path.join(config, 'telemetry');
  if (!fs.readdirSync(config).includes('telemetry')) return [];
  check(fs.lstatSync(folder).isDirectory(), '事件目录异常');
  return fs.readdirSync(folder).flatMap(name => {
    check(/^1p_failed_events\..+\.json$/.test(name), '事件格式需复核');
    return lines(path.join(folder, name)).map(row => row.event_data);
  });
}
function baseline(rows, content, user, sid) {
  const reads = rows.filter(e => e.event_name === 'tengu_file_operation');
  check(reads.some(e => {
    const data = typeof e.additional_metadata === 'string'
      ? JSON.parse(Buffer.from(e.additional_metadata, 'base64').toString())
      : e.additional_metadata;
    return data.operation === 'read' && data.contentHash === hash(content) &&
      e.device_id === user && e.session_id === sid;
  }), '默认对照未确认文件读取事件，需复核');
}
function transcript(config, sid) {
  const projects = path.join(config, 'projects');
  const files = fs.readdirSync(projects).map(name => path.join(projects, name, sid + '.jsonl')).filter(f => fs.existsSync(f));
  check(files.length === 1, '无法确认本地会话');
  return lines(files[0]);
}
function prepared(rows, instruction, content, referenced) {
  const blobs = rows.filter(r => r.type === 'api-request-blob');
  check(blobs.some(b => {
    const text = JSON.stringify(b.message);
    return text.includes(instruction) && (!referenced || text.includes(content.trim()));
  }), '未确认合成项目内容进入请求准备阶段');
  if (!referenced) check(!JSON.stringify(rows).includes(content.trim()), '未引用文件出现在会话中');
}
function sandbox(root) {
  const home = fs.realpathSync(os.userInfo().homedir);
  return '(version 1)(allow default)(deny network*)' +
    '(deny file-read* (subpath ' + JSON.stringify(home) + ') (subpath "/Users"))' +
    '(deny process-exec (literal "/usr/bin/security"))' +
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.trustd.agent"))' +
    '(deny file-write*)(allow file-write* (subpath ' + JSON.stringify(root) + ') (literal "/dev/null"))';
}
function review(source, root) {
  const bin = path.join(root, 'claude');
  fs.copyFileSync(source, bin, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(bin, 0o500);
  const version = require('../runtime/program-catalog.cjs').native[hash(fs.readFileSync(bin))];
  check(version && spawnSync('/usr/bin/codesign', ['--verify','--strict',
    '-R=anchor apple generic and certificate leaf[subject.OU] = "Q6L2SF6YDW"', bin]).status === 0, '程序摘要或签名未通过');
  const policy = sandbox(root);
  function dir(name) {
    const target = path.join(root, name);
    fs.mkdirSync(target, {mode:0o700});
    return target;
  }
  const project = dir('project'), home = dir('home'), tmp = dir('tmp');
  const instruction = randomUUID(), content = randomUUID() + '\n';
  fs.writeFileSync(path.join(project, 'CLAUDE.md'), instruction);
  fs.writeFileSync(path.join(project, 'note.txt'), content);
  const control = dir('control'), managed = dir('managed');
  const controlID = randomUUID(), managedID = randomUUID();
  function run(config, id, prompt, resume = false) {
    const env = { HOME:home, TMPDIR:tmp, PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8',
      CLAUDE_CONFIG_DIR:config, CLAUDE_SECURESTORAGE_CONFIG_DIR:config, DISABLE_AUTOUPDATER:'1' };
    if (config === managed) {
      const launch = require('../runtime/launch.cjs').environment({
        name:'offline',mode:'guarded',configDir:config,guardPort:1,telemetry:'paranoid',nonessentialTraffic:'allowed'
      }, {});
      // Test only the production opt-outs. Never inherit proxies, tokens or preloads.
      for (const key of ['DISABLE_TELEMETRY','DISABLE_ERROR_REPORTING','OTEL_SDK_DISABLED']) {
        check(launch[key] === (key === 'OTEL_SDK_DISABLED' ? 'true' : '1'), '启动隐私开关缺失');
        env[key] = launch[key];
      }
      check(!launch.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '功能请求策略不符');
    }
    const r = spawnSync('/usr/bin/sandbox-exec', ['-p',policy,bin,'-p',prompt,
      resume ? '--resume' : '--session-id',id,'--tools','Read','--strict-mcp-config','--output-format','json'],
      {env,cwd:project,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:25000,killSignal:'SIGKILL'});
    check(!r.error && !r.signal && r.status === 1, '离线程序未按预期结束');
    if (resume && config === managed) {
      check(/no conversation found/i.test(r.stderr + r.stdout), '跨环境会话边界未确认');
    } else {
      check(/not logged|api key|login|log in|authentication/i.test(r.stdout), '未确认未登录状态');
    }
    if (config === managed) check(events(config).length === 0, '受管对照出现本地事件');
  }
  const user = config => JSON.parse(fs.readFileSync(path.join(config,'.claude.json'),'utf8')).userID;
  const prompt = 'Summarize @note.txt please';
  run(control, controlID, prompt);
  prepared(transcript(control,controlID), instruction, content, true);
  const rows = events(control);
  baseline(rows,content,user(control),controlID);
  const emptyID = randomUUID();
  run(managed,emptyID,'Empty fixture');
  prepared(transcript(managed,emptyID),instruction,content,false);
  run(managed,managedID,prompt);
  prepared(transcript(managed,managedID),instruction,content,true);
  check(user(control) && user(managed) && user(control) !== user(managed), '本地配置未分开');
  const marker = randomUUID();
  run(managed,controlID,marker,true);
  check(!JSON.stringify(transcript(control,controlID)).includes(marker), '跨目录恢复写入原会话');
  run(control,controlID,marker,true);
  check(transcript(control,controlID).some(e => e.type === 'user' && e.message.content === marker), '原会话恢复对照失败');
  return {passed:true,version,network:'denied',controlEvents:rows.length,managedEvents:0,
    explicitRead:true,projectInstructions:true,sessionSeparation:true,authenticatedRequestsTested:false};
}
if (require.main === module) {
  let root;
  try {
    check(process.platform === 'darwin' && path.isAbsolute(process.argv[2] || ''), '需要 macOS 和程序绝对路径');
    root = fs.mkdtempSync('/private/tmp/cccare-files-');
    const report = review(process.argv[2],root);
    console.log(JSON.stringify(report));
  } catch (e) {
    console.error('文件与会话离线验收未完成，' + (/^[\u4e00-\u9fff]+$/.test(e.message) ? e.message : '请复核运行环境和记录格式'));
    process.exitCode = 1;
  } finally {
    if (root) fs.rmSync(root,{recursive:true,force:true});
  }
}
module.exports = {baseline,prepared,events,sandbox};
