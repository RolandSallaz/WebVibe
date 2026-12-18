package main

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHTTPSOnly(t *testing.T) {
	a := fixture(t)
	a.secure = true
	a.closed = true
	a.cookie = "__Host-wv_session"
	h := a.handler(host)
	request := func(scheme, origin, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", scheme+"://"+host+"/api/auth/"+path, strings.NewReader(creds))
		r.Header.Set("Origin", origin)
		r.Header.Set("X-WebVibe", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, tc := range [][3]string{{"http", "http://" + host, "login"}, {"https", "http://" + host, "login"}, {"https", "https://" + host, "register"}, {"https", "https://other.test", "login"}} {
		if w := request(tc[0], tc[1], tc[2]); w.Code != 403 {
			t.Fatal(tc, w.Code)
		}
	}
	a.closed = false
	w := request("https", "https://"+host, "register")
	if w.Code != 200 || w.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal(w.Code)
	}
	c := w.Result().Cookies()[0]
	if c.Name != "__Host-wv_session" || !c.Secure || c.Domain != "" || c.Path != "/" || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode {
		t.Fatal("invalid cookie policy")
	}
}
func TestPerIPLimit(t *testing.T) {
	var l limiter
	r := httptest.NewRequest("GET", "https://example.test/", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	if !l.allow(r, 1) {
		t.Fatal("first request")
	}
	r.Header.Set("X-Forwarded-For", "192.0.2.5")
	r.RemoteAddr = "127.0.0.1:5678"
	if l.allow(r, 1) {
		t.Fatal("same IP")
	}
	r.RemoteAddr = "127.0.0.2:1234"
	if !l.allow(r, 1) {
		t.Fatal("different IP")
	}
}
func TestProductionConfigFailsClosed(t *testing.T) {
	t.Setenv("WV_TLS_KEY", "")
	t.Setenv("WV_ACME_AGREE", "")
	t.Setenv("WV_ACME_EMAIL", "")
	t.Setenv("WV_DATA", t.TempDir())
	for _, o := range []string{"", "http://localhost", "https://example.org/", "https://user@localhost", "https://localhost:443", "https://localhost:65536", "https://localhost"} {
		t.Setenv("WV_ORIGIN", o)
		if _, err := config(); err == nil {
			t.Fatal(o)
		}
	}
}
func TestPreflightRejectsDrift(t *testing.T) {
	dir := t.TempDir()
	a, err := openApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer a.db.Close()
	if err = rehearse(dir); err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec("UPDATE versions SET checksum=X'00'"); err != nil {
		t.Fatal(err)
	}
	if err = rehearse(dir); err == nil {
		t.Fatal("accepted incompatible database")
	}
	var count int
	if a.db.QueryRow("SELECT count(*) FROM versions WHERE checksum=X'00'").Scan(&count) != nil || count == 0 {
		t.Fatal("changed live data")
	}
}
func TestSnapshot(t *testing.T) {
	dir := t.TempDir()
	a, err := openApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer a.db.Close()
	call(t, a.handler(host), nil, "POST", "auth/register", creds, 200)
	if err = snapshot(dir); err != nil {
		t.Fatal(err)
	}
	files, err := os.ReadDir(filepath.Join(dir, "backups"))
	if err != nil || len(files) != 1 {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "backups", files[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var name string
	if err = db.QueryRow("SELECT name FROM users").Scan(&name); err != nil || name != "alice" {
		t.Fatal(err)
	}
}
