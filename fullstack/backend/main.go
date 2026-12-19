package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

var assets = map[string]string{}

func (a *App) handler(host string) http.Handler {

	var firewall shield
	return firewall.wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("X-Frame-Options", "DENY")
		if a.secure {
			if r.TLS == nil {
				w.WriteHeader(403)
				return
			}
			h.Set("Strict-Transport-Security", "max-age=31536000")
		}
		origin := r.Header.Get("Origin")
		site := r.Header.Get("Sec-Fetch-Site")
		if r.Host != host || (origin != "" && origin != a.scheme()+host) || (site != "" && site != "none" && site != "same-origin") {
			w.WriteHeader(403)
			return
		}
		if a.secure {
			if code := incident(os.Getenv("WV_CONTROL"), r); code != 0 {
				w.WriteHeader(code)
				return
			}
		}
		path := r.URL.Path
		if path == "/healthz" && r.Method == "GET" {
			if a.db.PingContext(r.Context()) != nil {
				w.WriteHeader(503)
				return
			}
			h.Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]string{"status": "ok", "release": os.Getenv("WV_RELEASE")})
			return
		}
		if strings.HasPrefix(path, "/api/") {
			if !a.traffic.allow(r, 300) {
				h.Set("Retry-After", "60")
				w.WriteHeader(429)
				return
			}
			a.api(w, r)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			w.WriteHeader(405)
			return
		}
		if path == "/" {
			path = "/index.html"
		}
		if path == "/favicon.ico" {
			w.WriteHeader(204)
			return
		}
		data, ok := assets[path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		typ := map[string]string{".html": "text/html", ".css": "text/css", ".js": "text/javascript"}[filepath.Ext(path)]
		h.Set("Content-Type", typ+"; charset=utf-8")
		io.WriteString(w, data)
	}))
}

func (a *App) scheme() string {
	if a.secure {
		return "https://"
	}
	return "http://"
}
func main() {
	var e error
	policy, e = parsePolicy(rules)
	if e != nil {
		log.Fatal("invalid security.json")
	}
	if len(os.Args) == 2 {
		switch os.Args[1] {
		case "guard":
			if err := guard(); err != nil {
				log.Fatal(err)
			}
			return
		case "cert-agent", "api-agent":
			if err := agent(os.Args[1]); err != nil {
				log.Fatal(err)
			}
			return
		}
	}
	if len(os.Args) == 2 && (os.Args[1] == "serve" || os.Args[1] == "production-check") {
		p, err := config()
		if err != nil {
			log.Fatal(err)
		}
		if os.Args[1] == "production-check" {
			if err = rehearse(p.dir); err != nil {
				log.Fatal(err)
			}
			if err = sandboxCheck(false); err != nil {
				log.Fatal(err)
			}
			return
		}
		err = serveProduction(p)
		if control := os.Getenv("WV_CONTROL"); control != "" && os.Getenv("WV_BINARY") == "" {
			os.WriteFile(filepath.Join(control, "stopped"), nil, 0600)
		}
		if err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 1 && (os.Getenv("WV_ORIGIN") != "" || os.Getenv("WV_TLS_CERT") != "" || os.Getenv("WV_TLS_KEY") != "") {
		log.Fatal("use serve for HTTPS")
	}
	port := os.Getenv("WV_PORT")
	if port == "" {
		port = "4173"
	}
	dir := os.Getenv("WV_DATA")
	if dir == "" {
		dir = ".wv-data"
	}
	if len(os.Args) > 1 {
		if err := command(dir, os.Args[1:]); err != nil {
			log.Fatal(err)
		}
		return
	}
	if _, err := os.Stat(filepath.Join(dir, ".production")); !os.IsNotExist(err) {
		log.Fatal("production data requires HTTPS serve")
	}
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", port))
	if err != nil {
		log.Fatal(err)
	}
	host := listener.Addr().String()
	a, err := openApp(dir)
	if err != nil {
		log.Fatal(err)
	}
	defer a.db.Close()
	a.cookie += "_" + strings.Split(host, ":")[1]
	server := newServer(a.handler(host))
	fmt.Println("http://" + host)
	log.Fatal(server.Serve(listener))
}
