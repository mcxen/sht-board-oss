FROM metacubex/mihomo:v1.19.35 AS core
FROM oven/bun:1.4.0 AS bun
FROM node:24-bookworm-slim AS web
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /web
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY index.html tsconfig*.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN bun run build

FROM golang:1.27.2-alpine AS backend
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -o /sht-board .

FROM alpine:3.23
LABEL org.opencontainers.image.source="https://github.com/mcxen/sht-board-oss" \
    org.opencontainers.image.licenses="AGPL-3.0-only AND GPL-3.0-only"
RUN apk add --no-cache ca-certificates libwebp tzdata && \
    adduser -D -u 10001 board && mkdir -p /app/data && chown board /app/data
WORKDIR /app
COPY LICENSE LICENSE.mihomo /app/
COPY --from=core /mihomo /usr/local/bin/mihomo
COPY --from=backend /sht-board /usr/local/bin/sht-board
COPY --from=web /web/dist ./dist
ENV SHT_LISTEN=0.0.0.0:6970 SHT_CLASH_BIN=/usr/local/bin/mihomo
USER board
EXPOSE 6970
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -q -O /dev/null http://127.0.0.1:6970/api/status || exit 1
ENTRYPOINT ["/usr/local/bin/sht-board"]
