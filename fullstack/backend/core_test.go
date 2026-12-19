package main

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAccessAndSessionRevocation(t *testing.T) {
	a := fixture(t)
	h := a.handler(host)
	old := access
	defer func() { access = old }()
	access = accessPolicy{Email: true, Roles: map[string]map[string]string{"viewer": {"projects": "read"}}}
	if !validLogin("alice@example.com") || validLogin("Name <a@b.com>") {
		t.Fatal("address")
	}
	c := call(t, h, nil, "POST", "auth/register", creds, 200).Result().Cookies()[0]
	call(t, h, c, "GET", "projects", "", 403)
	if _, err := a.db.Exec("INSERT INTO roles SELECT id,'viewer' FROM users"); err != nil {
		t.Fatal(err)
	}
	call(t, h, c, "GET", "projects", "", 200)
	call(t, h, c, "POST", "projects", sample, 403)
	c2 := call(t, h, nil, "POST", "auth/login", creds, 200).Result().Cookies()[0]
	call(t, h, c2, "POST", "auth/revoke-others", "", 204)
	call(t, h, c, "GET", "auth/sessions", "", 401)
	call(t, h, c2, "GET", "auth/sessions", "", 200)
}
func TestIncidentTTL(t *testing.T) {
	d := t.TempDir()
	r := httptest.NewRequest("GET", "/api/projects/1", nil)
	f := filepath.Join(d, "deny-projects")
	if err := os.WriteFile(f, nil, 0600); err != nil || incident(d, r) != 403 {
		t.Fatal("deny")
	}
	past := time.Now().Add(-2 * time.Hour)
	if os.Chtimes(f, past, past) != nil || incident(d, r) != 0 {
		t.Fatal("expiry")
	}
	if os.WriteFile(filepath.Join(d, "lockdown"), nil, 0600) != nil || incident(d, r) != 503 || incident(d, httptest.NewRequest("GET", "/healthz", nil)) != 0 {
		t.Fatal("lockdown")
	}
}
