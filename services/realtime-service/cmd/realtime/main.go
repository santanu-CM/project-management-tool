package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/codersmind/realtime-service/internal/config"
	"github.com/codersmind/realtime-service/internal/consumer"
	"github.com/codersmind/realtime-service/internal/fanout"
	"github.com/codersmind/realtime-service/internal/hub"
	"github.com/codersmind/realtime-service/internal/membership"
	"github.com/codersmind/realtime-service/internal/metrics"
	"github.com/codersmind/realtime-service/internal/policy"
	"github.com/codersmind/realtime-service/internal/sse"
	"github.com/codersmind/redisutil"
	"github.com/redis/go-redis/v9"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))

	cfg, err := config.Load()
	if err != nil {
		slog.Error("config_invalid", "err", err.Error())
		os.Exit(1)
	}
	never, err := policy.LoadNeverBroadcast(cfg.NeverBroadcastFile)
	if err != nil {
		slog.Error("never_broadcast_load_failed", "err", err.Error())
		os.Exit(1)
	}
	if err := policy.MustNoOverlap(policy.AllowList, never); err != nil {
		slog.Error("allow_list_invalid", "err", err.Error())
		os.Exit(1)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	opt, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		slog.Error("redis_url_invalid", "err", err.Error())
		os.Exit(1)
	}
	rdb := redis.NewClient(opt)
	if err := redisutil.Ping(ctx, rdb); err != nil {
		slog.Error("redis_ping_failed", "err", err.Error())
		os.Exit(1)
	}
	defer rdb.Close()

	pool, err := membership.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("postgres_connect_failed", "err", err.Error())
		os.Exit(1)
	}
	defer pool.Close()
	access := membership.NewCache(membership.PostgresLookup(pool), cfg.MembershipTTL)
	slog.Info("project_scoping_enabled", "membershipTtl", cfg.MembershipTTL.String())

	h := hub.New(hub.WithProjectAccess(access))
	counters := &metrics.Counters{ScopeDropped: h.ScopeDropped}
	proc := fanout.Processor{
		Redis:   rdb,
		Hub:     h,
		Never:   never,
		Allow:   policy.AllowList,
		Metrics: counters,
	}

	mux := http.NewServeMux()
	mux.Handle("/metrics", counters.Handler(h.ConnectionCount))
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.Handle("/events", sse.Handler{Secret: cfg.JWTSecret, Hub: h})
	server := &http.Server{Addr: cfg.MetricsAddr, Handler: mux}
	go func() {
		slog.Info("http_listen", "addr", cfg.MetricsAddr)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("http_server_failed", "err", err.Error())
		}
	}()

	go func() {
		if err := proc.ListenPubSub(ctx); err != nil && ctx.Err() == nil {
			slog.Error("pubsub_stopped", "err", err.Error())
		}
	}()

	c := consumer.Consumer{
		Redis:   rdb,
		Stream:  cfg.StreamKey,
		Group:   cfg.GroupName,
		Name:    cfg.ConsumerName,
		Handler: proc,
	}
	go func() {
		if err := c.Run(ctx); err != nil && ctx.Err() == nil {
			slog.Error("consumer_stopped", "err", err.Error())
		}
	}()

	<-ctx.Done()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = server.Shutdown(shutdownCtx)
	slog.Info("realtime_service_stopped")
}
