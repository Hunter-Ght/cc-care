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
