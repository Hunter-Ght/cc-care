# Mihomo runtime

This directory contains a separate, unmodified upstream Mihomo executable and
the source archive for the same pinned release. Mihomo is licensed under
GPL-3.0; see LICENSE. CC Care communicates with this separate executable using
its local HTTP controller and proxy protocols. CC Care's own (proprietary)
license does not relicense or restrict Mihomo.

Upstream: https://github.com/MetaCubeX/mihomo/tree/v1.19.32

Binary release: https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.32

Corresponding source: mihomo-v1.19.32-source.tar.gz, included alongside the
binary. The source includes the upstream build definitions, go.mod and go.sum.
Use the upstream source and instructions for reproduction and dependencies.
The manifest records the downloaded archive digest, executable digest and
source digest. macOS packaging applies certificate-free local ad-hoc signing
and records the resulting binary digest separately from its upstream digest.

No Clash Party application source is included or used as CC Care code.
