FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8790 DATA_DIR=/data
# The announcer's voice (Piper TTS). Optional: the build carries on without it.
COPY scripts/get-piper.mjs /tmp/get-piper.mjs
RUN node /tmp/get-piper.mjs && rm -f /tmp/piper.tgz /tmp/get-piper.mjs
COPY package.json channels.example.json server.js ./
COPY lib ./lib
COPY public ./public
VOLUME /data
EXPOSE 8790
HEALTHCHECK --interval=60s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8790/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
