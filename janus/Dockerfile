FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends janus && rm -rf /var/lib/apt/lists/*
COPY janus.jcfg.tmpl /etc/janus/janus.jcfg.tmpl
COPY janus.plugin.streaming.jcfg /etc/janus/janus.plugin.streaming.jcfg
COPY janus.plugin.videoroom.jcfg /etc/janus/janus.plugin.videoroom.jcfg
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
