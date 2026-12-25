# isp_2 怎么加入 Clash Party 的机场订阅

默认把 `isp_2` 加入 AI、Google 和日常总分组的候选列表，保留你自由选择机场或 ISP 的权利。这不会自动切换任何组当前选中的节点。若只希望 Claude 使用，可把目标策略组留空。机场原有规则、DNS、TUN 和其他节点保留。

它保留了你需要的 Reality 修正：

```js
'.["reality-opts"]["support-x25519mlkem768"] = true'
```

这条修正作用于 isp_2 来源，不会用一个新对象替换整份 `reality-opts`。原来的公钥、short-id 等字段由来源保留。它不是所有 3X-UI 节点通用必需项；这里按你这份已确认需要它的来源开启。

## 先核对这三处

- 来源名称：`isp_2`。
- 来源地址：示例是 `http://127.0.0.1:38324/download/isp_2`。先确认本机 Sub-Store 正在运行，且实际端口确实是 38324；另一台电脑的本机地址不会自动在这台电脑生效。
- 策略组名字：需要与当前机场订阅里的名字完全一致。你之前写的是 AI、Google、YepFast-椰皮加速。如果不需要把 ISP 放到某个组，删除 `targetNames` 数组里对应的名字即可。

`isp_2` 是来源名，不是具体节点名。不要把旧过滤器 `^LA_ISP-1291qp3oh9$` 简单改成 isp_2。导入并重载后，从实际加载的节点列表里选 Claude 要用的那个节点。

## 在 Clash Party 里使用

1. 先导出或另存一份当前覆写，保留原文件作为备份。
2. 如果当前覆写只是机场原配置，在 Clash Party 新建 JavaScript 覆写，粘贴下方完整脚本，关联到正在使用的机场订阅，然后手动重载。
3. 如果当前覆写已经有 `la_isp` 导入、旧 Claude Guard 或 DNS 改动，先不要把整份脚本删掉换成下方这份。重复的导入应核对后只保留一份，Guard 和 DNS 需要成套迁移。
4. 重载后，在 Clash Party 看目标组是否出现 ISP 节点，再回到 CC Care 读取节点。选择来源为 isp_2 的实际节点，确认国家，按流程继续准备和检查。

把 ISP 加入策略组只是增加候选项，不会自动改变这些组当前选中的节点。CC Care 的 Claude 专用出口由程序另外生成，不依赖 AI、Google 等日常组当前选中了谁。

如果报“找不到唯一策略组”，请核对名字。如果报“已有同名来源设置不同”，说明还有另一段覆写或订阅自己定义了 isp_2。不要盲目覆盖；核对后只保留一份负责这个来源的配置。

## 如果你还在使用旧 Claude Guard

原来的 `claude-guard-exit`、`claude-guard-upstream`、7898 入口，以及 DNS 中的 `#claude-guard-exit` 是一套关联配置。

不能只删分组和入口，却留下指向它的 DNS。也不要把旧 Guard 的入口直接当成 CC Care 的入口使用。先在 CC Care 的来源工具里只读检查当前脚本，备份后核对旧服务、旧会话和 DNS，再迁移。

只读检查不会执行覆写、自动停止服务、删除旧配置或修改系统网络。提示只按脚本文本识别，注释也可能被识别，需要人工核对实际状态。

下面的来源脚本不修改 DNS，所以它也不能单独证明防 DNS 泄露已完成。CC Care 中的 DNS 策略和 Mac IPv6 设置需要分别查看。

## 完整脚本

同一份可直接复制的文件放在 `examples/clash-party-isp_2.js`。先核对上方地址与组名，再使用。

```js
// CC Care · 额外 ISP 来源覆写
// 只加入来源和候选项；不修改 DNS/TUN，不包含旧 Claude Guard。
// 请先核对本机 Sub-Store 的地址和端口；节点来源名不是具体节点名。
function main(config) {
  const providerName = "isp_2";
  const targetNames = ["AI","Google","YepFast-椰皮加速"];
  const wanted = {
    "type": "http",
    "url": "http://127.0.0.1:38324/download/isp_2",
    "path": "./proxy_providers/isp_2.yaml",
    "interval": 86400,
    "proxy": "DIRECT",
    "override": {
      "override-expr": [
        ".[\"reality-opts\"][\"support-x25519mlkem768\"] = true"
      ]
    },
    "health-check": {
      "enable": true,
      "url": "https://www.gstatic.com/generate_204",
      "interval": 300
    }
  };
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("原订阅配置无效");
  const groups = config["proxy-groups"] || [];
  if (!Array.isArray(groups)) throw new Error("原订阅策略组格式无效");
  const selected = targetNames.map(function(name) {
    const matches = groups.filter(function(g) { return g && g.name === name; });
    if (matches.length !== 1) throw new Error("原订阅中找不到唯一策略组：" + name);
    const group = matches[0];
    if (group.use !== undefined && (!Array.isArray(group.use) || group.use.some(function(x) { return typeof x !== "string"; }))) throw new Error("策略组 use 格式无效：" + name);
    return group;
  });
  const sources = config["proxy-providers"] || {};
  if (!sources || typeof sources !== "object" || Array.isArray(sources)) throw new Error("原订阅节点来源格式无效");
  if (config.proxies !== undefined && !Array.isArray(config.proxies)) throw new Error("原订阅节点列表格式无效");
  if (groups.some(function(g) { return g && g.name === providerName; }) || (config.proxies || []).some(function(p) { return p && p.name === providerName; })) throw new Error("来源名称与已有节点或策略组重名：" + providerName);
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") { const result = {}; Object.keys(value).sort().forEach(function(k) { result[k] = canonical(value[k]); }); return result; }
    return value;
  }
  if (Object.prototype.hasOwnProperty.call(sources, providerName) && JSON.stringify(canonical(sources[providerName])) !== JSON.stringify(canonical(wanted))) throw new Error("已有同名来源设置不同，请先核对：" + providerName);
  config["proxy-providers"] = sources;
  sources[providerName] = wanted;
  selected.forEach(function(group) {
    group.use = group.use || [];
    if (group.use.indexOf(providerName) === -1) group.use.push(providerName);
  });
  return config;
}
```

本轮生成、静态和隔离测试不包含真实 ISP 连通性、OAuth 或 Claude 聊天验收。
