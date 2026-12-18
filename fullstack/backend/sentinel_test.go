package main

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestSentinel(t *testing.T) {
	for bits := 0; bits < 16; bits++ {
		s := guardSample{CPU: 100, RSS: 500 << 10}
		s.decide(bits&1 != 0, bits&2 != 0, bits&4 != 0, bits&8 != 0)
		if s.Quarantine != (bits&(bits-1) != 0) {
			t.Fatalf("%d %+v", bits, s)
		}
	}
}
func TestFirewall(t *testing.T) {
	for _, path := range []string{"/api/../x", "/api//x", "/api/x?before=2&before=3", "/api/a%2Fb", "/api/%00", "/api/a?query=text"} {
		if invalidRequest(httptest.NewRequest("GET", path, nil)) == 0 {
			t.Error(path)
		}
	}
	if invalidRequest(httptest.NewRequest("GET", "/api/x?before=2", nil)) != 0 {
		t.Fatal("cursor")
	}
	if invalidRequest(httptest.NewRequest("GET", "/api/x", strings.NewReader("abc"))) != 400 {
		t.Fatal("GET body")
	}
	var s shield
	h := s.wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(401) }))
	for i := 0; i < 6; i++ {
		r := httptest.NewRequest("POST", "/api/auth/login", nil)
		r.Header.Set("X-Forwarded-For", string(rune('a'+i)))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if (w.Code == 429) != (i == 5) {
			t.Fatal(w.Code)
		}
	}
	now := time.Now()
	if s.blocked("192.0.2.1", false, now.Add(time.Minute)) {
		t.Fatal("temporary ban")
	}
	if !s.blocked("192.0.2.1", true, now.Add(time.Minute)) || !s.blocked("192.0.2.1", false, now.Add(99*time.Second)) {
		t.Fatal("adaptive ban")
	}
}
func TestEgress(t *testing.T) {
	p, e := parsePolicy([]byte(`{"mode":"strict","network":"deny","allow":["api.example.org"]}`))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = target("https://api.example.org/data", p.Allow); e != nil {
		t.Fatal(e)
	}
	for _, raw := range []string{"http://api.example.org", "https://other.example.org", "https://api.example.org:9443", "https://x@api.example.org", "https://127.0.0.1"} {
		if _, e = target(raw, p.Allow); e == nil {
			t.Fatal(raw)
		}
	}
	for _, ip := range []string{"127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "::ffff:192.168.0.1", "fc00::1", "64:ff9b::1"} {
		if public(netip.MustParseAddr(ip)) {
			t.Fatal(ip)
		}
	}
	if !public(netip.MustParseAddr("1.1.1.1")) {
		t.Fatal("public IP")
	}
	for _, raw := range []string{`{}`, `{"mode":"strict","network":"deny","exec":true}`, `{"mode":"strict","network":"deny","allow":["*.example.org"]}`} {
		if _, e = parsePolicy([]byte(raw)); e == nil {
			t.Error(raw)
		}
	}
}

func TestTrends(t *testing.T) {
	var history trend
	for i := 0; i < 30; i++ {
		history.observe(&guardSample{CPU: 5, RSS: 32000}, false)
	}
	for i := 0; i < 15; i++ {
		s := guardSample{CPU: 96, RSS: 110000, TCP: 30}
		history.observe(&s, false)
		if s.Quarantine || strings.Contains(strings.Join(s.Signals, ","), "miner") {
			t.Fatal("load alone", s)
		}
		if i == 0 && len(s.Signals) != 3 {
			t.Fatal(s)
		}
	}
	s := guardSample{CPU: 96, RSS: 110000}
	history.observe(&s, true)
	if !strings.Contains(strings.Join(s.Signals, ","), "possible-miner") || s.Quarantine {
		t.Fatal(s)
	}
	t.Setenv("WV_ALERT", "inline-secret")
	if _, err := webhook(); err == nil {
		t.Fatal("inline secret")
	}
}
