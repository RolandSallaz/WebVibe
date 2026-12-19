package main

import (
	"net/http"
	"net/mail"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

func (a *App) role(id int64) string {
	var role string
	if a.db.QueryRow("SELECT role FROM roles WHERE user_id=?", id).Scan(&role) != nil {
		return ""
	}
	return role
}
func validLogin(name string) bool {
	if username.MatchString(name) {
		return true
	}
	if !access.Email || len(name) > 254 {
		return false
	}
	addr, e := mail.ParseAddress(name)
	return e == nil && addr.Address == name
}
func permission(role, model string) string {
	for _, grants := range access.Roles {
		if _, ok := grants[model]; ok {
			return access.Roles[role][model]
		}
	}
	return "own"
}
func (a *App) allowedValue(id int64, model, key string, value any) bool {
	rule := access.Rules[model][key]
	switch v := value.(type) {
	case int64:
		if rule.Min != nil && v < *rule.Min {
			return false
		}
		if rule.Ref != "" {
			if _, ok := a.models[rule.Ref]; !ok {
				return false
			}
			perm := permission(a.role(id), rule.Ref)
			var n int
			if perm == "" || a.db.QueryRow("SELECT count(*) FROM \"wv_"+rule.Ref+"\" WHERE id=? AND (owner_id=? OR ?)", v, id, perm == "read" || perm == "manage").Scan(&n) != nil || n != 1 {
				return false
			}
		}
	case string:
		if rule.Required && strings.TrimSpace(v) == "" || len(rule.Enum) > 0 && !slices.Contains(rule.Enum, v) {
			return false
		}
		if rule.Kind == "email" {
			addr, e := mail.ParseAddress(v)
			if e != nil || addr.Address != v {
				return false
			}
		}
	}
	return true
}

var safePath = regexp.MustCompile("^[a-z][a-z0-9_-]{0,39}$")

func incident(dir string, r *http.Request) int {
	if dir == "" || r.URL.Path == "/healthz" {
		return 0
	}
	if _, e := os.Stat(filepath.Join(dir, "lockdown")); !os.IsNotExist(e) {
		return 503
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/"), "/")
	if len(parts) > 0 && safePath.MatchString(parts[0]) {
		file := filepath.Join(dir, "deny-"+parts[0])
		if info, e := os.Stat(file); e == nil && time.Since(info.ModTime()) < time.Hour {
			return 403
		}
	}
	return 0
}
func (a *App) roleAction(w http.ResponseWriter, r *http.Request) {
	uid, _, e := a.user(r)
	if e != nil || r.Method != "GET" {
		fail(w, 403)
		return
	}
	role := a.role(uid)
	grants := map[string]string{}
	for k := range a.models {
		if p := permission(role, k); p != "" {
			grants[k] = p
		}
	}
	reply(w, 200, Object{"role": role, "grants": grants})
}
