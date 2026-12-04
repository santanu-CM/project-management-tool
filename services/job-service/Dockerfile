FROM golang:1.22-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 TZ=UTC
COPY packages/redisutil ./packages/redisutil
COPY services/job-service/go.mod services/job-service/go.sum ./services/job-service/
WORKDIR /src/services/job-service
RUN go mod download
COPY services/job-service/ ./
RUN go build -o /job ./cmd/job

FROM alpine:3.20
WORKDIR /app
ENV TZ=UTC
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /job /job
EXPOSE 8082
CMD ["/job"]
