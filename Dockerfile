# Smart HRM — production image.
#
# Works on Railway, Fly, a plain VPS, or `docker run`:
#   docker build -t smart-hrm .
#   docker run -p 4000:4000 -v hrm-data:/data \
#     -e SESSION_SECRET=$(openssl rand -hex 32) smart-hrm
#
# Railway: this file is detected automatically at the repo root. Add a volume
# mounted at /data, and set HRM_DB=/data/hrm.sqlite (the default here).
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    HRM_DB=/data/hrm.sqlite \
    HRM_DEMO=0

WORKDIR /app

# su-exec lets the entrypoint drop from root to `node` after fixing volume ownership.
RUN apk add --no-cache su-exec

# No install step: the app has zero dependencies.
COPY package.json ./
COPY server.js ./
COPY src ./src
COPY public ./public
# The PDF writer ships its own Arabic font, so the payslip prints on the server.
COPY assets ./assets
COPY deploy ./deploy

RUN chmod +x deploy/entrypoint.sh && mkdir -p /data && chown -R node:node /app /data
# The data directory is a mounted volume: `-v hrm-data:/data` with docker,
# or a Railway volume mounted at /data. No VOLUME directive here, because
# Railway rejects Dockerfile VOLUME instructions.

# Railway injects PORT; the server reads it. 0.0.0.0 so the platform can reach it.
EXPOSE 4000

# Cold start is a single Node process with no build step: ~200 ms locally.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/deploy/entrypoint.sh"]
CMD ["node", "server.js"]
