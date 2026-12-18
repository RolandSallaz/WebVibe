package main

import (
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var assets = map[string]string{}

func (a *App) handler(host string) http.Handler {

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		origin := r.Header.Get("Origin")
		site := r.Header.Get("Sec-Fetch-Site")
		if r.Host != host || (origin != "" && origin != "http://"+host) || (site != "" && site != "none" && site != "same-origin") {
			w.WriteHeader(403)
			return
		}
		path := r.URL.Path
		if strings.HasPrefix(path, "/api/") {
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
	})
}

func main() {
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
	server := http.Server{Handler: a.handler(host), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16384}
	fmt.Println("http://" + host)
	log.Fatal(server.Serve(listener))
}
