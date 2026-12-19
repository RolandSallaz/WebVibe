package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Warnings never count towards quarantine. Compare against earlier samples only.
type trend struct {
	cpu, rss, tcp, children float64
	n, busy                 int
}

func (t *trend) observe(s *guardSample, outbound bool) {
	if s.CPU < 0 || s.RSS < 0 {
		return
	}
	if s.CPU >= 85 {
		t.busy++
	} else {
		t.busy = 0
	}
	if t.n >= 10 {
		if float64(s.CPU) > t.cpu+50 {
			s.Signals = append(s.Signals, "cpu-spike")
		}
		if float64(s.RSS) > t.rss*1.5+32768 {
			s.Signals = append(s.Signals, "rss-spike")
		}
		if float64(s.TCP) > t.tcp*3+15 {
			s.Signals = append(s.Signals, "tcp-spike")
		}
		if float64(s.Children) > t.children+0.8 {
			s.Signals = append(s.Signals, "process-spike")
		}
	}
	if t.busy >= 10 {
		s.Signals = append(s.Signals, "sustained-cpu")
		if outbound || s.Children > 0 && float64(s.Children) > t.children+0.5 {
			s.Signals = append(s.Signals, "possible-miner")
		}
	}
	t.n++
	weight := 1 / float64(min(t.n, 30))
	smooth := func(old float64, v int64) float64 { return old + weight*(float64(v)-old) }
	t.cpu = smooth(t.cpu, s.CPU)
	t.rss = smooth(t.rss, s.RSS)
	t.tcp = smooth(t.tcp, int64(s.TCP))
	t.children = smooth(t.children, int64(s.Children))
}

var badAlert = errors.New("invalid private webhook configuration")

func webhook() (string, error) {
	return loadHook(os.Getenv("WV_ALERT"), os.Getenv("WV_VAULT"), os.Getenv("WV_VAULT_KEY"))
}
func loadHook(ref, root, keyFile string) (string, error) {
	if ref == "" {
		return "", nil
	}

	if !regexp.MustCompile("^vault:[a-z][a-z0-9_-]{0,47}$").MatchString(ref) || !filepath.IsAbs(root) || !filepath.IsAbs(keyFile) {
		return "", badAlert
	}
	secret := filepath.Join(root, strings.TrimPrefix(ref, "vault:")+".secret")
	for _, file := range []string{keyFile, secret} {
		st, e := os.Lstat(file)
		if e != nil || !st.Mode().IsRegular() || st.Size() > 66000 || filepath.Separator == '/' && st.Mode().Perm()&0077 != 0 {
			return "", badAlert
		}
	}
	key, e := os.ReadFile(keyFile)
	if e != nil || len(key) != 32 {
		return "", badAlert
	}
	buf, e := os.ReadFile(secret)
	if e != nil || len(buf) < 28 {
		return "", badAlert
	}
	block, e := aes.NewCipher(key)
	if e != nil {
		return "", badAlert
	}
	g, e := cipher.NewGCM(block)
	if e != nil {
		return "", badAlert
	}
	plain, e := g.Open(nil, buf[:12], buf[12:], []byte(ref))
	if e != nil {
		return "", badAlert
	}
	raw := strings.TrimSpace(string(plain))
	u, e := url.Parse(raw)
	if e != nil || !domain.MatchString(u.Hostname()) {
		return "", badAlert
	}
	_, e = target(raw, []string{u.Hostname()})
	if e != nil {
		return "", badAlert
	}
	return raw, nil
}
func notify(raw string, s guardSample) {
	u, e := url.Parse(raw)
	if e != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", u.Hostname())
	if e != nil || len(ips) == 0 {
		return
	}
	for _, ip := range ips {
		if !public(ip) {
			return
		}
	}
	tr := &http.Transport{DisableKeepAlives: true, MaxResponseHeaderBytes: 8192, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(ips[0].String(), "443"))
	}}
	payload, _ := json.Marshal(map[string]any{"at": s.At, "signals": s.Signals, "quarantine": s.Quarantine})
	req, e := http.NewRequestWithContext(ctx, "POST", raw, bytes.NewReader(payload))
	if e != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, e := tr.RoundTrip(req)
	if e == nil {
		resp.Body.Close()
	}
}
