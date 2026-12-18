package main

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const host = "127.0.0.1:4173"
const creds = `{"name":"alice","password":"sample-long-password"}`
const sample = `{"title":"Атлас","days":7,"done":true}`

func call(t *testing.T, h http.Handler, c *http.Cookie, method, path, data string, status int) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, "http://"+host+"/api/"+path, strings.NewReader(data))
	r.Header.Set("Origin", "http://"+host)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-WebVibe", "1")
	if c != nil {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, status)
	}
	return w
}
func fixture(t *testing.T) *App {
	t.Helper()
	a, err := openApp(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.db.Close() })
	return a
}
func TestSessions(t *testing.T) {
	a := fixture(t)
	h := a.handler(host)
	c := call(t, h, nil, "POST", "auth/register", creds, 200).Result().Cookies()[0]
	if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode {
		t.Fatal("cookie")
	}
	call(t, h, nil, "POST", "auth/register", creds, 409)
	call(t, h, nil, "POST", "auth/login", strings.Replace(creds, "sample", "wrong", 1), 401)
	call(t, h, c, "POST", "auth/logout", "", 200)
	call(t, h, c, "GET", "projects", "", 401)
	c = call(t, h, nil, "POST", "auth/login", creds, 200).Result().Cookies()[0]
	call(t, h, c, "GET", "projects", "", 200)
	if _, err := a.db.Exec("UPDATE sessions SET expires=0"); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, "GET", "projects", "", 401)
}
func TestIsolation(t *testing.T) {
	a := fixture(t)
	h := a.handler(host)
	c := call(t, h, nil, "POST", "auth/register", creds, 200).Result().Cookies()[0]
	other := call(t, h, nil, "POST", "auth/register", strings.Replace(creds, "alice", "bob", 1), 200).Result().Cookies()[0]
	// Supply an independent resource so adding application fields never breaks this test.
	_, err := a.db.Exec("CREATE TABLE wv_fixture(id INTEGER PRIMARY KEY,owner_id INTEGER,title TEXT,days INTEGER,done INTEGER)")
	if err != nil {
		t.Fatal(err)
	}
	a.models["fixture"] = map[string]string{"title": "text", "days": "integer", "done": "boolean"}
	call(t, h, c, "POST", "fixture", sample, 201)
	if call(t, h, other, "GET", "fixture", "", 200).Body.String() != "[]\n" {
		t.Fatal("leak")
	}
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		call(t, h, other, method, "fixture/1", map[string]string{"PUT": sample}[method], 404)
	}
	call(t, h, c, "PUT", "fixture/1", strings.Replace(sample, "7", "42", 1), 204)
	got := call(t, h, c, "GET", "fixture/1", "", 200).Body.String()
	if !strings.Contains(got, `"days":42`) || !strings.Contains(got, `"done":true`) {
		t.Fatal(got)
	}
	call(t, h, c, "POST", "fixture", `{"owner_id":1,"title":"test","done":true}`, 422)
	call(t, h, c, "POST", "fixture", strings.Replace(sample, "7", "2.3", 1), 422)
	call(t, h, c, "POST", "fixture", `{"days":1,"days":2}`, 400)
	call(t, h, c, "DELETE", "fixture/1", "", 204)
	call(t, h, c, "GET", "fixture/1", "", 404)
}
func TestRequestPolicy(t *testing.T) {
	h := fixture(t).handler(host)
	for _, path := range []string{"/.wv-data/app.sqlite", "/backend/main.go", "/api/auth/register"} {
		r := httptest.NewRequest("POST", "http://"+host+path, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 405 && w.Code != 403 {
			t.Fatal(path, w.Code)
		}
	}
	call(t, h, nil, "POST", "auth/login", strings.Repeat("x", 65537), 413)
}
func TestMigrations(t *testing.T) {
	db, _ := sql.Open("sqlite", ":memory:")
	defer db.Close()
	makeSQL := func(q ...string) []byte { b, _ := json.Marshal(Migration{SQL: q}); return b }
	scripts := [][]byte{makeSQL("CREATE TABLE demo(title TEXT)", "INSERT INTO demo VALUES ('kept')")}
	if _, err := migrate(db, scripts); err != nil {
		t.Fatal(err)
	}
	alter := "ALTER TABLE demo ADD COLUMN done INTEGER DEFAULT 0"
	if _, err := migrate(db, append(scripts, makeSQL(alter, "invalid SQL"))); err == nil {
		t.Fatal("no rollback")
	}
	scripts = append(scripts, makeSQL(alter))
	for range 2 {
		if _, err := migrate(db, scripts); err != nil {
			t.Fatal(err)
		}
	}
	var title string
	if db.QueryRow("SELECT title FROM demo WHERE done=0").Scan(&title) != nil || title != "kept" {
		t.Fatal("lost row")
	}
	if _, err := migrate(db, scripts[:1]); err == nil {
		t.Fatal("downgrade")
	}
	scripts[0] = makeSQL("SELECT 1")
	if _, err := migrate(db, scripts); err == nil {
		t.Fatal("checksum")
	}
}
func TestNoLegacyImport(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "plan.json")
	if err := os.WriteFile(file, []byte(sample), 0600); err != nil {
		t.Fatal(err)
	}
	a, err := openApp(dir)
	if err != nil {
		t.Fatal(err)
	}
	a.db.Close()
	b, _ := os.ReadFile(file)
	if string(b) != sample {
		t.Fatal("changed legacy plan")
	}
}
