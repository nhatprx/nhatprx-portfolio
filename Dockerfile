# The whole site in one container: nginx for the pages, and the API behind it. Made for a Kerness VPS, and works with any Docker:
#   docker build -t portfolio . && docker run -p 3000:3000 -v portfolio:/data -e ADMIN_PASSKEY=... portfolio
FROM node:24-trixie-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
RUN node server/container/version.mjs > server/VERSION

FROM node:24-trixie-slim AS api
WORKDIR /api
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM ubuntu:26.04
# The commands of the terminal on the page run in here: procps has ps, free, top and uptime.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl libatomic1 libstdc++6 nginx-light procps \
  && rm -rf /var/lib/apt/lists/* /etc/nginx/sites-enabled/default
COPY --from=node:24-trixie-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=build /src/dist /var/www/html
COPY --from=api /api/node_modules /home/ubuntu/nhatprx-api/node_modules
COPY --from=build /src/server /home/ubuntu/nhatprx-api
RUN rm -rf /home/ubuntu/nhatprx-api/test && id ubuntu >/dev/null
WORKDIR /home/ubuntu/nhatprx-api
ENV NODE_ENV=production DATA_DIR=/data LOG_DIR=/var/log/portfolio SERVER_NAME=nhatprx-server SERVER_PLATFORM="Kerness VPS"
# Where the content was before. It is taken over once, into an empty /data.
ENV CONTENT_SEED_URL=https://nhatprx-portfolio-resumes-815802019553.s3.ap-southeast-1.amazonaws.com/content/portfolio-content.json
EXPOSE 3000
CMD ["sh", "container/start.sh"]
