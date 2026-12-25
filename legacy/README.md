# 原 cac 遗留资料

这里是 CC Care 所基于的 [nmhjklnm/cac](https://github.com/nmhjklnm/cac) 1.5.7 的文档站（`upstream-docs/`，Mintlify 格式），仅供参考。

其中的命令（例如 `cac docker`）、安装方式和保护声明**不适用于 CC Care**，也不是 CC Care 的验收结论。CC Care 的文档目录见 [docs/README.md](../docs/README.md)。

原 cac 的 MIT 许可声明保留在 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。


## 历史开发工具

`docker-tests/` 保留原 cac 的两套 Docker 试验配方和脚本，仅用于追溯，不属于 CC Care 的严格容器模式或当前验收流程。需要复现时，从仓库根目录执行 `docker build -f legacy/docker-tests/Dockerfile.real-test ... .`。

原版下载安装器已移除：它会安装另一个上游项目，不是 CC Care 的安装入口。历史版本仍可从 Git 记录追溯。当前开发依赖在仓库根目录用 `npm ci --ignore-scripts` 安装。

旧版 Shell 工具由 `bash legacy/build.sh` 生成，可通过 `node bin/cac.cjs legacy …` 调用。旧版 Windows 启动脚本位于本目录，当前 Windows 预览版入口见仓库 README。
