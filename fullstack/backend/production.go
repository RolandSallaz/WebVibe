package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/crypto/acme/autocert"
	"net"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type production struct {
	host, addr, dir string
	tls             *tls.Config
	register        bool
}

func config() (production, error) {
	var p production
	origin := os.Getenv("WV_ORIGIN")
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || origin != "https://"+u.Host || strings.ToLower(origin) != origin || u.Port() == "443" || strings.HasSuffix(origin, ":") {
		return p, errors.New("WV_ORIGIN must be canonical https://hostname[:port] without a slash")
	}
	port := u.Port()
	if port == "" {
		port = "443"
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
		return p, errors.New("invalid HTTPS port")
	}
	bind := os.Getenv("WV_BIND")
	if bind == "" {
		bind = "127.0.0.1"
	}
	if net.ParseIP(bind) == nil {
		return p, errors.New("WV_BIND must be an IP")
	}
	p.host = u.Host
	listenPort := os.Getenv("WV_LISTEN_PORT")
	if listenPort == "" {
		listenPort = port
	}
	local, err := strconv.Atoi(listenPort)
	if err != nil || local < 1 || local > 65535 || strconv.Itoa(local) != listenPort {
		return p, errors.New("invalid WV_LISTEN_PORT")
	}
	p.addr = net.JoinHostPort(bind, listenPort)
	p.dir = os.Getenv("WV_DATA")
	if !filepath.IsAbs(p.dir) {
		return p, errors.New("WV_DATA must be absolute")
	}
	if info, err := os.Lstat(p.dir); err == nil {
		if !info.IsDir() || (filepath.Separator == '/' && info.Mode().Perm()&0077 != 0) {
			return p, errors.New("WV_DATA must be a private directory (0700)")
		}
	} else if !os.IsNotExist(err) {
		return p, err
	}
	switch os.Getenv("WV_REGISTRATION") {
	case "open":
		p.register = true
	case "", "closed":
	default:
		return p, errors.New("invalid WV_REGISTRATION")
	}
	if os.Getenv("WV_ACME_EMAIL") != "" || os.Getenv("WV_ACME_AGREE") != "" {
		email := os.Getenv("WV_ACME_EMAIL")
		contact, err := mail.ParseAddress(email)
		if err != nil || contact.Address != email || os.Getenv("WV_ACME_AGREE") != "yes" {
			return p, errors.New("ACME requires WV_ACME_EMAIL and explicit WV_ACME_AGREE=yes")
		}
		if port != "443" || net.ParseIP(u.Hostname()) != nil || !strings.Contains(u.Hostname(), ".") || strings.ContainsAny(u.Hostname(), "*_") || strings.HasSuffix(u.Hostname(), ".") {
			return p, errors.New("ACME requires a public DNS name on port 443")
		}
		if os.Getenv("WV_TLS_KEY") != "" || os.Getenv("WV_TLS_CERT") != "" || os.Getenv("WV_TLS_CA") != "" {
			return p, errors.New("choose ACME or PEM")
		}
		manager := autoManager(u.Hostname(), email, p.dir)
		p.tls = manager.TLSConfig()
		p.tls.MinVersion = tls.VersionTLS13
		return p, nil
	}
	key := os.Getenv("WV_TLS_KEY")
	info, err := os.Stat(key)
	if err != nil || !info.Mode().IsRegular() {
		return p, errors.New("invalid WV_TLS_KEY")
	}
	if filepath.Separator == '/' && info.Mode().Perm()&0007 != 0 {
		return p, errors.New("TLS key accessible to others")
	}
	pair, err := tls.LoadX509KeyPair(os.Getenv("WV_TLS_CERT"), key)
	if err != nil {
		return p, fmt.Errorf("TLS certificate/key: %w", err)
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return p, err
	}
	opts := x509.VerifyOptions{DNSName: u.Hostname(), Intermediates: x509.NewCertPool()}
	if ca := os.Getenv("WV_TLS_CA"); ca != "" {
		b, err := os.ReadFile(ca)
		opts.Roots = x509.NewCertPool()
		if err != nil || !opts.Roots.AppendCertsFromPEM(b) {
			return p, errors.New("invalid WV_TLS_CA")
		}
	}
	for _, raw := range pair.Certificate[1:] {
		cert, err := x509.ParseCertificate(raw)
		if err != nil {
			return p, err
		}
		opts.Intermediates.AddCert(cert)
	}
	if _, err = leaf.Verify(opts); err != nil {
		return p, err
	}
	p.tls = &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{pair}}
	return p, nil
}

// The manager keeps keys and renewals on the serving host across releases.
func autoManager(domain, email, dir string) *autocert.Manager {
	return &autocert.Manager{Prompt: autocert.AcceptTOS, Email: email,
		HostPolicy: autocert.HostWhitelist(domain), Cache: autocert.DirCache(filepath.Join(dir, "acme"))}
}

// A consistent SQLite copy before replacing the running application.
func snapshot(dir string) error {
	dst := filepath.Join(dir, "backups", time.Now().UTC().Format("20060102T150405.000000000")+".sqlite")
	return copyDatabase(dir, dst)
}

// Rehearse migrations on a private copy before stopping the active release.
func rehearse(dir string) error {
	if _, err := os.Stat(filepath.Join(dir, "app.sqlite")); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(dir, ".preflight-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err = copyDatabase(dir, filepath.Join(tmp, "app.sqlite")); err != nil {
		return err
	}
	a, err := openApp(tmp)
	if err != nil {
		return err
	}
	return a.db.Close()
}

func copyDatabase(dir, dst string) error {
	file := filepath.Join(dir, "app.sqlite")
	if _, err := os.Stat(file); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	db, err := sql.Open("sqlite", file)
	if err != nil {
		return err
	}
	defer db.Close()
	folder := filepath.Dir(dst)
	if err = os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	if _, err = db.Exec("VACUUM INTO ?", dst+".partial"); err != nil {
		return err
	}
	return os.Rename(dst+".partial", dst)
}

func serveProduction(p production) error {
	if err := requireLimits(); err != nil {
		return err
	}
	listener, err := net.Listen("tcp", p.addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	if err = os.MkdirAll(p.dir, 0700); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(p.dir, ".production"), nil, 0600); err != nil {
		return err
	}
	if os.Getenv("WV_STAGE") == "1" {
		id := filepath.Base(os.Getenv("WV_CONTROL"))
		if len(id) != 36 {
			return errors.New("missing deployment control")
		}
		err = copyDatabase(p.dir, filepath.Join(p.dir, "backups", id+".sqlite"))
	} else {
		err = snapshot(p.dir)
	}
	if err != nil {
		return err
	}
	a, err := openApp(p.dir)
	if err != nil {
		return err
	}
	defer a.db.Close()
	// Open a single report before lockdown. The application cannot open other
	// files for writing in its release directory after this point.
	var report *os.File
	if path := os.Getenv("WV_CONTROL"); path != "" {
		report, err = os.OpenFile(filepath.Join(path, "sandbox.json"), os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
		if err != nil {
			return err
		}
		defer report.Close()
	}
	if os.Getenv("WV_ACME_EMAIL") != "" {
		c, e := startAgent("cert-agent")
		if e != nil {
			return e
		}
		defer c.in.Close()
		p.tls.GetCertificate = c.certificate
	}
	if len(policy.Allow) > 0 {
		a.broker, err = startAgent("api-agent")
		if err != nil {
			return err
		}
		defer a.broker.in.Close()
	}
	if err = protect(p.dir, false); err != nil {
		return err
	}
	if report != nil {
		if err = json.NewEncoder(report).Encode(map[string]any{"pid": os.Getpid(), "linux": runtime.GOOS == "linux", "release": os.Getenv("WV_RELEASE"), "acme": false, "certAgent": os.Getenv("WV_ACME_EMAIL") != "", "apiAgent": a.broker != nil}); err != nil {
			return err
		}
		report.Close()
	}
	a.secure = true
	a.closed = !p.register
	a.cookie = "__Host-wv_session"
	handler := a.handler(p.host)
	if os.Getenv("WV_STAGE") == "1" {
		next := handler
		marker := filepath.Join(os.Getenv("WV_CONTROL"), "ready")
		handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/healthz" {
				if _, err := os.Stat(marker); err != nil {
					w.WriteHeader(503)
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
	server := newServer(handler)
	server.TLSConfig = p.tls
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if os.Getenv("WV_BINARY") != "" {
		go func() { var b [1]byte; os.Stdin.Read(b[:]); stop() }()
	}
	control := os.Getenv("WV_CONTROL")
	if control != "" {
		go func() {
			tick := time.NewTicker(250 * time.Millisecond)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					if _, err := os.Stat(filepath.Join(control, "stop")); err == nil {
						stop()
						return
					}
				}
			}
		}()
	}
	done := make(chan error, 1)
	go func() {
		<-ctx.Done()
		deadline, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		done <- server.Shutdown(deadline)
	}()
	err = server.ServeTLS(listener, "", "")
	if errors.Is(err, http.ErrServerClosed) {
		return <-done
	}
	return err
}

func newServer(handler http.Handler) *http.Server {
	return &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16384}
}
