package main

import (
	"net"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
)

type penalty struct {
	failures       int
	until, expires time.Time
}
type shield struct {
	sync.Mutex
	clients map[string]penalty
	sweep   time.Time
	traffic limiter
}

func (s *shield) blocked(ip string, failed bool, now time.Time) bool {
	s.Lock()
	defer s.Unlock()
	if s.clients == nil {
		s.clients = make(map[string]penalty)
	}
	if now.After(s.sweep) {
		for k, v := range s.clients {
			if !now.Before(v.expires) {
				delete(s.clients, k)
			}
		}
		s.sweep = now.Add(time.Minute)
	}
	p := s.clients[ip]
	if now.Before(p.until) {
		return true
	}
	if !failed {
		return false
	}
	if !now.Before(p.expires) {
		p = penalty{}
	}
	if p.failures == 0 && len(s.clients) >= 8192 {
		return true
	}
	p.failures++
	if p.failures >= 5 {
		p.until = now.Add(time.Second * 30 << min(p.failures-5, 4))
	}
	p.expires = now.Add(10 * time.Minute)
	s.clients[ip] = p
	return !p.until.IsZero() && now.Before(p.until)
}

var queryShape = regexp.MustCompile("^before=[0-9]{1,19}$")

func invalidRequest(r *http.Request) int {
	u := r.URL
	if len(r.RequestURI) > 2048 {
		return 414
	}
	if r.ContentLength > 65536 {
		return 413
	}
	switch r.Method {
	case "GET", "HEAD", "DELETE":
		if r.ContentLength != 0 {
			return 400
		}
	case "POST", "PUT":
	default:
		return 405
	}
	if u.RawPath != "" || strings.ContainsAny(u.Path, "\\%\x00") || path.Clean(u.Path) != u.Path || r.Header.Get("Content-Encoding") != "" {
		return 400
	}
	if u.RawQuery != "" && (!strings.HasPrefix(u.Path, "/api/") || r.Method != "GET" || !queryShape.MatchString(u.RawQuery)) {
		return 400
	}
	return 0
}

type responseCode struct {
	http.ResponseWriter
	status int
}

func (w *responseCode) WriteHeader(code int) { w.status = code; w.ResponseWriter.WriteHeader(code) }
func (s *shield) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip, _, _ := net.SplitHostPort(r.RemoteAddr)
		if r.URL.Path == "/healthz" && r.Method == "GET" && net.ParseIP(ip).IsLoopback() && invalidRequest(r) == 0 {
			next.ServeHTTP(w, r)
			return
		}
		if s.blocked(ip, false, time.Now()) || !s.traffic.allow(r, 600) {
			w.Header().Set("Retry-After", "30")
			w.WriteHeader(429)
			return
		}
		if code := invalidRequest(r); code != 0 {
			s.blocked(ip, true, time.Now())
			w.WriteHeader(code)
			return
		}
		out := &responseCode{ResponseWriter: w}
		next.ServeHTTP(out, r)
		if (out.status == 401 && r.URL.Path == "/api/auth/login") || out.status == 429 {
			s.blocked(ip, true, time.Now())
		}
	})
}
