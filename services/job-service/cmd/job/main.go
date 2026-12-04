package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/codersmind/job-service/internal/config"
	"github.com/codersmind/job-service/internal/metrics"
	"github.com/codersmind/job-service/internal/migrate"
	"github.com/codersmind/job-service/internal/publisher"
	"github.com/codersmind/job-service/internal/runner"
	"github.com/codersmind/job-service/internal/store"
	"github.com/codersmind/job-service/migrations"
	"github.com/codersmind/redisutil"
	"github.com/redis/go-redis/v9"
	"github.com/robfig/cron/v3"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})))

	cfg, err := config.Load()
	if err != nil {
		slog.Error("config_invalid", "err", err.Error())
		os.Exit(1)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	pool, err := store.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("postgres_connect_failed", "err", err.Error())
		os.Exit(1)
	}
	defer pool.Close()

	if err := migrate.Apply(ctx, pool, migrations.Files); err != nil {
		slog.Error("migrate_failed", "err", err.Error())
		os.Exit(1)
	}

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

	counters := &metrics.Counters{}
	mux := http.NewServeMux()
	mux.Handle("/metrics", counters.Handler())
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	server := &http.Server{Addr: cfg.MetricsAddr, Handler: mux}
	go func() {
		slog.Info("metrics_listen", "addr", cfg.MetricsAddr)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			slog.Error("metrics_server_failed", "err", err.Error())
		}
	}()

	jobs := runner.Runner{
		Store:      store.Store{Pool: pool},
		Pub:        publisher.RedisPublisher{Redis: rdb, Stream: cfg.StreamKey},
		Metrics:    counters,
		StaleAfter: cfg.StaleRunAfter,
	}

	c := cron.New(cron.WithLocation(time.UTC))
	if _, err := c.AddFunc(cfg.CronSpec, func() {
		jobs.DueDateReminders(ctx)
		jobs.FileCleanup(ctx)
		jobs.ProjectDailyStats(ctx)
	}); err != nil {
		slog.Error("cron_invalid", "err", err.Error())
		os.Exit(1)
	}
	c.Start()
	slog.Info("scheduler_started", "spec", cfg.CronSpec)

	if cfg.RunOnStart {
		jobs.DueDateReminders(ctx)
		jobs.FileCleanup(ctx)
		jobs.ProjectDailyStats(ctx)
	}

	<-ctx.Done()
	stopCtx := c.Stop()
	<-stopCtx.Done()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = server.Shutdown(shutdownCtx)
	slog.Info("job_service_stopped")
}
