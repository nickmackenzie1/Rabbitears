FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8790 DATA_DIR=/data
COPY package.json channels.example.json server.js ./
COPY lib ./lib
COPY public ./public
VOLUME /data
EXPOSE 8790
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8790/api/health || exit 1
CMD ["node", "server.js"]
