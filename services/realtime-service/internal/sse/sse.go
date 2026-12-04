package sse

import (
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/codersmind/realtime-service/internal/auth"
	"github.com/codersmind/realtime-service/internal/hub"
)

type Handler struct {
	Secret    string
	Hub       *hub.Hub
	Heartbeat time.Duration
}

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ticket := r.URL.Query().Get("ticket")
	claims, err := auth.VerifySSE(h.Secret, ticket)
	if err != nil {
		http.Error(w, `{"success":false,"data":null,"error":{"code":"AUTH_UNAUTHORIZED"}}`, http.StatusUnauthorized)
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "stream unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	ch, unsub := h.Hub.Subscribe(claims.OrgID, claims.Sub)
	defer unsub()
	slog.Info("sse_connected", "orgId", claims.OrgID, "userId", claims.Sub)

	hb := h.Heartbeat
	if hb <= 0 {
		hb = 15 * time.Second
	}
	tick := time.NewTicker(hb)
	defer tick.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			_, _ = fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
		case payload, ok := <-ch:
			if !ok {
				return
			}
			_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
			flusher.Flush()
		}
	}
}
