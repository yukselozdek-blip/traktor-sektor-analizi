FROM n8nio/n8n:latest

USER root

COPY start-n8n.sh /bootstrap/start-n8n.sh

RUN chmod +x /bootstrap/start-n8n.sh

ENTRYPOINT ["/bootstrap/start-n8n.sh"]
