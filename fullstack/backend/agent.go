package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"encoding/json"
	"errors"
	"golang.org/x/crypto/acme"
	"golang.org/x/crypto/acme/autocert"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

//go:embed security.json
var rules []byte

type settings struct {
	Mode    string   `json:"mode"`
	Network string   `json:"network"`
	Allow   []string `json:"allow"`
}

var policy settings
var denied = errors.New("network policy denied request")
var domain = regexp.MustCompile("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$")

func parsePolicy(b []byte) (settings, error) {
	var p settings
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || d.Decode(new(any)) != io.EOF || p.Mode != "strict" || p.Network != "deny" || len(p.Allow) > 32 {
		return p, denied
	}
	for _, h := range p.Allow {
		if len(h) > 253 || !domain.MatchString(h) || net.ParseIP(h) != nil {
			return p, denied
		}
	}
	return p, nil
}

func public(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
		return false
	}
	if ip.Is6() && !netip.MustParsePrefix("2000::/3").Contains(ip) {
		return false
	}
	for _, r := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4", "168.63.129.16/32", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"} {
		if netip.MustParsePrefix(r).Contains(ip) {
			return false
		}
	}
	return true
}
func target(raw string, allow []string) (string, error) {
	u, e := url.Parse(raw)
	if e != nil || len(raw) > 2048 || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Host == "" || !slices.Contains(allow, u.Host) {
		return "", denied
	}
	return u.Host, nil
}
func fetchJSON(raw string) ([]byte, error) {
	host, e := target(raw, policy.Allow)
	if e != nil {
		return nil, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if e != nil || len(ips) == 0 {
		return nil, denied
	}
	for _, ip := range ips {
		if !public(ip) {
			return nil, denied
		}
	}
	// One resolution, no ambient proxy, cookies, redirects or forwarded headers.
	tr := &http.Transport{DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 16384, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(ips[0].String(), "443"))
	}}
	req, e := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if e != nil {
		return nil, denied
	}
	resp, e := tr.RoundTrip(req)
	if e != nil {
		return nil, denied
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, denied
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, 65537))
	if e != nil || len(b) > 65536 || !json.Valid(b) {
		return nil, denied
	}
	return b, nil
}

type request struct {
	ID        uint64
	URL       string
	Challenge bool
}
type answer struct {
	ID    uint64
	Data  []byte
	Chain [][]byte
}

func handleRequest(m *autocert.Manager, q request) answer {
	a := answer{ID: q.ID}
	if m == nil {
		a.Data, _ = fetchJSON(q.URL)
		return a
	}
	hello := &tls.ClientHelloInfo{ServerName: strings.TrimPrefix(os.Getenv("WV_ORIGIN"), "https://"), SignatureSchemes: []tls.SignatureScheme{tls.ECDSAWithP256AndSHA256}, SupportedCurves: []tls.CurveID{tls.CurveP256}, CipherSuites: []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256}}
	if q.Challenge {
		hello.SupportedProtos = []string{acme.ALPNProto}
	}
	if cert, e := m.GetCertificate(hello); e == nil {
		a.Chain = cert.Certificate
		a.Data, _ = x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	}
	return a
}
func agent(role string) error {
	if e := requireLimits(); e != nil {
		return e
	}
	var m *autocert.Manager
	if role == "cert-agent" {
		p, e := config()
		if e != nil {
			return e
		}
		if os.Getenv("WV_ACME_AGREE") != "yes" {
			return denied
		}
		m = autoManager(p.host, os.Getenv("WV_ACME_EMAIL"), p.dir)
	}
	if e := protectAgent(os.Getenv("WV_DATA"), m != nil); e != nil {
		return e
	}
	scan := bufio.NewScanner(os.Stdin)
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(answer{}); err != nil {
		return err
	}
	var mu sync.Mutex
	slots := make(chan struct{}, 16)
	for scan.Scan() {
		var q request
		if json.Unmarshal(scan.Bytes(), &q) != nil {
			return denied
		}
		select {
		case slots <- struct{}{}:
		default:
			return denied
		}
		go func() {
			defer func() { <-slots }()
			a := handleRequest(m, q)
			mu.Lock()
			defer mu.Unlock()
			enc.Encode(a)
		}()
	}
	return scan.Err()
}

type pipeClient struct {
	sync.Mutex
	next    uint64
	pending map[uint64]chan answer
	in      io.WriteCloser
	done    chan struct{}
}

func startAgent(role string) (*pipeClient, error) {
	exe, e := os.Executable()
	if e != nil {
		return nil, e
	}
	cmd := exec.Command(exe, role)
	cmd.Stderr = os.Stderr
	in, e := cmd.StdinPipe()
	if e != nil {
		return nil, e
	}
	out, e := cmd.StdoutPipe()
	if e != nil {
		return nil, e
	}
	if e = cmd.Start(); e != nil {
		return nil, e
	}
	dec := json.NewDecoder(out)
	var ready answer
	if e = dec.Decode(&ready); e != nil {
		in.Close()
		cmd.Wait()
		return nil, errors.New("network agent unavailable")
	}
	c := &pipeClient{in: in, pending: make(map[uint64]chan answer), done: make(chan struct{})}
	go func() {
		defer cmd.Wait()
		defer close(c.done)

		for {
			var a answer
			if dec.Decode(&a) != nil {
				return
			}
			c.Lock()
			ch := c.pending[a.ID]
			c.Unlock()
			if ch != nil {
				ch <- a
			}
		}
	}()
	return c, nil
}
func (c *pipeClient) call(q request) (answer, error) {
	if c == nil {
		return answer{}, denied
	}
	c.Lock()
	if len(c.pending) >= 12 && !q.Challenge || len(c.pending) >= 15 {
		c.Unlock()
		return answer{}, denied
	}
	c.next++
	q.ID = c.next
	ch := make(chan answer, 1)
	c.pending[q.ID] = ch
	err := json.NewEncoder(c.in).Encode(q)
	c.Unlock()
	defer func() { c.Lock(); delete(c.pending, q.ID); c.Unlock() }()
	if err == nil {
		select {
		case a := <-ch:
			if len(a.Data) > 0 {
				return a, nil
			}
		case <-c.done:
		case <-time.After(2 * time.Minute):
		}
	}
	return answer{}, denied
}
func (c *pipeClient) certificate(h *tls.ClientHelloInfo) (*tls.Certificate, error) {
	if "https://"+h.ServerName != os.Getenv("WV_ORIGIN") {
		return nil, denied
	}
	a, e := c.call(request{Challenge: len(h.SupportedProtos) == 1 && h.SupportedProtos[0] == acme.ALPNProto})
	if e != nil {
		return nil, e
	}
	key, e := x509.ParsePKCS8PrivateKey(a.Data)
	return &tls.Certificate{Certificate: a.Chain, PrivateKey: key}, e
}

// Server-side helper. Never forward an untrusted URL from a browser.
func (a *App) getJSON(raw string, dst any) error {
	if _, e := target(raw, policy.Allow); e != nil {
		return e
	}
	resp, e := a.broker.call(request{URL: raw})
	if e != nil {
		return e
	}
	return json.Unmarshal(resp.Data, dst)
}
