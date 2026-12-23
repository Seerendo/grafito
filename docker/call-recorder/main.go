// The recorder of Grafito's calls. Grafito asks it to record one and gives it what it needs for
// that call alone: a pass to enter it and a word to hand over the file.
package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/livekit/protocol/logger"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

func env(name, otherwise string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return otherwise
}

func encode(value any) []byte {
	data, _ := json.Marshal(value)
	return data
}

type server struct {
	mu      sync.Mutex
	going   map[string]*recording
	closing bool
	most    int
	token   func() string
	livekit string
	grafito string
	spool   string
	log     *slog.Logger
}

var goodID = regexp.MustCompile(`^[0-9a-f-]{36}$`)

type order struct {
	ID     string `json:"id"`
	Token  string `json:"token"`
	Secret string `json:"secret"`
}

func answer(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(encode(value))
}

func (s *server) allowed(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, request *http.Request) {
		want := s.token()
		got, _ := strings.CutPrefix(request.Header.Get("authorization"), "Bearer ")
		if want == "" || subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
			answer(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, request)
	}
}

func (s *server) start(w http.ResponseWriter, request *http.Request) {
	var o order
	if err := json.NewDecoder(http.MaxBytesReader(w, request.Body, 16<<10)).Decode(&o); err != nil ||
		!goodID.MatchString(o.ID) || o.Token == "" || o.Secret == "" {
		answer(w, http.StatusBadRequest, map[string]string{"error": "bad order"})
		return
	}
	s.mu.Lock()
	_, already := s.going[o.ID]
	full := len(s.going) >= s.most
	if !already && !full && !s.closing {
		s.going[o.ID] = nil
	}
	closing := s.closing
	s.mu.Unlock()
	if already {
		answer(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if full || closing {
		answer(w, http.StatusTooManyRequests, map[string]string{"error": "full"})
		return
	}
	a := &app{base: s.grafito + "/api/calls/recordings/" + o.ID, secret: o.Secret,
		client: &http.Client{Timeout: 2 * time.Minute}}
	r, err := record(o.ID, a, filepath.Join(s.spool, o.ID), s.livekit, o.Token, s.log)
	s.mu.Lock()
	if err != nil {
		delete(s.going, o.ID)
	} else {
		s.going[o.ID] = r
		if s.closing {
			r.stop("restart")
		}
	}
	s.mu.Unlock()
	if err != nil {
		s.log.Error("could not enter the call", "recording", o.ID, "error", err)
		answer(w, http.StatusBadGateway, map[string]string{"error": "call"})
		return
	}
	s.log.Info("recording", "recording", o.ID)
	go func() {
		<-r.finished
		s.mu.Lock()
		delete(s.going, o.ID)
		s.mu.Unlock()
	}()
	answer(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) stop(w http.ResponseWriter, request *http.Request) {
	s.mu.Lock()
	r := s.going[request.PathValue("id")]
	s.mu.Unlock()
	if r == nil {
		answer(w, http.StatusNotFound, map[string]string{"error": "not recording"})
		return
	}
	r.stop("asked")
	answer(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	answer(w, http.StatusOK, map[string]int{"going": len(s.going), "most": s.most})
}

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	// Its library tells every step of every connection.
	lksdk.SetLogger(logger.GetDiscardLogger())
	address := env("RECORDER_LISTEN", ":7890")
	if len(os.Args) > 1 && os.Args[1] == "health" {
		client := http.Client{Timeout: 3 * time.Second}
		response, err := client.Get("http://127.0.0.1" + address[strings.LastIndex(address, ":"):] + "/health")
		if err != nil || response.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		return
	}
	most, err := strconv.Atoi(env("CALLS_MAX_RECORDINGS", "4"))
	if err != nil || most < 1 {
		most = 4
	}
	tokenFile := env("RECORDER_TOKEN_FILE", "/keys/recorder-token")
	s := &server{going: map[string]*recording{}, most: most, log: log,
		livekit: env("LIVEKIT_URL", "ws://livekit:7880"),
		grafito: strings.TrimSuffix(env("GRAFITO_URL", "http://app:8080"), "/"),
		spool:   env("RECORDER_SPOOL", "/spool"),
		// Read each time: Grafito writes it on its first start, and may change it.
		token: func() string {
			data, _ := os.ReadFile(tokenFile)
			return strings.TrimSpace(string(data))
		},
	}
	routes := http.NewServeMux()
	routes.HandleFunc("GET /health", s.health)
	routes.HandleFunc("POST /recordings", s.allowed(s.start))
	routes.HandleFunc("DELETE /recordings/{id}", s.allowed(s.stop))
	web := &http.Server{Addr: address, Handler: routes, ReadHeaderTimeout: 10 * time.Second}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	go func() {
		if err := web.ListenAndServe(); err != http.ErrServerClosed {
			log.Error("cannot listen", "error", err)
			os.Exit(1)
		}
	}()
	log.Info("listening", "address", address, "most", most)
	<-ctx.Done()

	// Told to stop: every recording is closed and handed over first.
	s.mu.Lock()
	s.closing = true
	var left []*recording
	for _, r := range s.going {
		if r != nil {
			r.stop("restart")
			left = append(left, r)
		}
	}
	s.mu.Unlock()
	for _, r := range left {
		<-r.finished
	}
	_ = web.Close()
}
