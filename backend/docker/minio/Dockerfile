# Tự build MinIO từ mã nguồn chính thức trên GitHub do Docker Hub & Quay.io đã khóa pull ẩn danh
FROM golang:1.24-alpine AS builder

RUN apk add --no-cache git ca-certificates

WORKDIR /src
# Clone nông nhánh mặc định của MinIO để giảm dung lượng và thời gian tải
RUN git clone --depth 1 https://github.com/minio/minio.git .

# Biên dịch binary tĩnh không phụ thuộc CGO
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /usr/local/bin/minio .

# Image runtime tối giản, cài sẵn curl cho Docker healthcheck
FROM alpine:3.21

RUN apk add --no-cache ca-certificates curl tzdata

COPY --from=builder /usr/local/bin/minio /usr/local/bin/minio

EXPOSE 9000 9001
VOLUME ["/data"]

ENTRYPOINT ["minio"]
