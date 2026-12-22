FROM node:22-alpine

WORKDIR /app

COPY package.json VERSION icon.png icon.svg ./
COPY .minimax-plugin ./.minimax-plugin
COPY miniapp ./miniapp
COPY scripts ./scripts

ENV HOST=0.0.0.0
ENV PORT=7860
ENV QUESTIONFLOW_DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 7860

CMD ["node", "scripts/web-server.mjs"]
