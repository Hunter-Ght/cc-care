# CC Care strict mode image (runtime/strict-container.cjs). Workload and egress
# share it. It holds no Claude: the reviewed Linux program is mounted read-only
# at /usr/local/bin/claude from CC Care's store (runtime/container-cli.cjs), so a
# Claude version change does not rebuild the image. No Node.js, no npm.
FROM debian:bookworm-slim
# socat is used only by the egress container, which runs the same image.
# Per-environment uid/gid 1000 user entries are supplied at runtime via read-only
# /etc/passwd and /etc/group overlays so no static "claude" account exists in the image.
# A new home volume is first mounted (as uid 1000, no capabilities) on
# /usr/local/share/home-template so Docker copies this skeleton and its uid 1000
# ownership into it, like a normal new account home; workloads then mount it at /home/<user>.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git socat locales tzdata \
    && for lang in en_US ja_JP zh_TW zh_HK en_GB en_CA en_AU en_SG de_DE fr_FR ko_KR; do echo "$lang.UTF-8 UTF-8" >> /etc/locale.gen; done \
    && locale-gen && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /usr/local/share/home-template && cp -a /etc/skel/. /usr/local/share/home-template/ \
    && chown -R 1000:1000 /usr/local/share/home-template && chmod 755 /usr/local/share/home-template
COPY start.sh /usr/local/bin/start.sh
RUN chmod 755 /usr/local/bin/start.sh
WORKDIR /tmp
ENV DISABLE_AUTOUPDATER=1
ENTRYPOINT ["/usr/local/bin/start.sh"]
CMD ["claude"]
