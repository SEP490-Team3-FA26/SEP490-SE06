# ============================================================
# Stage 1: Dependencies (full – cần devDeps để build TS)
# ============================================================
FROM node:20-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

# ============================================================
# Stage 2: Build – compile TypeScript → JavaScript
# ============================================================
FROM node:20-alpine AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build tất cả services (nest build sẽ output vào ./dist) — fail-fast nếu có lỗi biên dịch
RUN npm run build:all

# ============================================================
# Stage 3: Runner – chỉ chứa file JS đã compiled (ít RAM hơn nhiều)
# ============================================================
FROM node:20-alpine AS runner
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Chỉ copy production dependencies (không có devDeps)
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --legacy-peer-deps

# Copy compiled JS và cấu hình tối thiểu (không copy source TS apps/ vào image production)
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/tsconfig*.json ./

# Chạy bằng user non-root (node) kèm group mosquitto (gid 1883) để ghi server.key quyền 0640
RUN addgroup -g 1883 mosquitto && addgroup node mosquitto \
    && mkdir -p /app/iot-pki /app/iot-pki-broker \
    && chown -R node:node /app /app/iot-pki \
    && chown -R node:mosquitto /app/iot-pki-broker

USER node

EXPOSE 4000

# Chạy compiled JS – tiết kiệm RAM so với ts-node
CMD ["npm", "run", "start:all:prod"]
