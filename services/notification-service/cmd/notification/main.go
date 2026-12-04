package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/codersmind/notification-service/internal/config"
	"github.com/codersmind/notification-service/internal/consumer"
	"github.com/codersmind/notification-service/internal/handler"
	"github.com/codersmind/notification-service/internal/mailer"
	"github.com/codersmind/notification-service/internal/metrics"
	"github.com/codersmind/notification-service/internal/ratelimit"
	"github.com/codersmind/notification-service/internal/templates"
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

	tmpl, err := templates.Load(
		"templates/password_reset.txt",
		"templates/invite_created.txt",
		"templates/task_assigned.txt",
		"templates/due_date_reminder.txt",
		"templates/discussion_notify.txt",
	)
	if err != nil {
		slog.Error("templates_load_failed", "err", err.Error())
		os.Exit(1)
	}

	opt, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		slog.Error("redis_url_invalid", "err", err.Error())
		os.Exit(1)
	}
	rdb := redis.NewClient(opt)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := redisutil.Ping(ctx, rdb); err != nil {
		slog.Error("redis_ping_failed", "err", err.Error())
		os.Exit(1)
	}

	counters := &metrics.Counters{DailyLimit: cfg.SMTPDailyLimit}
	limiter := ratelimit.NewRedisDaily(rdb, cfg.SMTPDailyLimit)
	counters.SentToday = func() int64 {
		n, err := limiter.SentToday(context.Background())
		if err != nil {
			return -1
		}
		return n
	}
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

	slog.Info("smtp_configured", "host", cfg.SMTPHost, "port", cfg.SMTPPort, "tls", cfg.SMTPTLS, "auth", cfg.SMTPUsername != "")
	slog.Info("smtp_daily_limit_configured", "limit", cfg.SMTPDailyLimit, "warnAt", limiter.WarnAt(), "authReserve", cfg.SMTPDailyAuthReserve)

	c := &consumer.Consumer{
		Redis:  rdb,
		Stream: cfg.StreamKey,
		Group:  cfg.GroupName,
		Name:   cfg.ConsumerName,
		Handler: handler.Handler{
			Mailer: mailer.Mailer{
				Host:     cfg.SMTPHost,
				Port:     cfg.SMTPPort,
				From:     cfg.SMTPFrom,
				Username: cfg.SMTPUsername,
				Password: cfg.SMTPPassword,
				TLSMode:  cfg.SMTPTLS,
			},
			Templates:    tmpl,
			AppPublicURL: cfg.AppPublicURL,
			Metrics:      counters,
			Limiter:      limiter,
			AuthReserve:  cfg.SMTPDailyAuthReserve,
		},
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- c.Run(ctx)
	}()

	select {
	case <-ctx.Done():
	case err := <-errCh:
		if err != nil && err != context.Canceled {
			slog.Error("consumer_stopped", "err", err.Error())
		}
	}

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = server.Shutdown(shutdownCtx)
	_ = rdb.Close()
	slog.Info("notification_service_stopped")
}
