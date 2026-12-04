FROM golang:1.22-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 TZ=UTC
COPY packages/redisutil ./packages/redisutil
COPY services/realtime-service/go.mod services/realtime-service/go.sum ./services/realtime-service/
WORKDIR /src/services/realtime-service
RUN go mod download
COPY services/realtime-service/ ./
RUN go build -o /realtime ./cmd/realtime

FROM alpine:3.20
WORKDIR /app
ENV TZ=UTC NEVER_BROADCAST_FILE=/app/never-broadcast.json
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /realtime /realtime
COPY packages/event-contract/never-broadcast.json /app/never-broadcast.json
EXPOSE 8083
CMD ["/realtime"]
