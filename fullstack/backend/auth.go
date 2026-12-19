package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"golang.org/x/crypto/argon2"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type limiter struct {
	sync.Mutex
	start  time.Time
	counts map[string]int
}

func (l *limiter) allow(r *http.Request, limit int) bool {
	l.Lock()
	defer l.Unlock()
	if time.Since(l.start) >= time.Minute {
		l.start = time.Now()
		l.counts = make(map[string]int)
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if _, ok := l.counts[ip]; !ok && len(l.counts) >= 8192 {
		return false
	}
	l.counts[ip]++
	return l.counts[ip] <= limit
}

var slots = make(chan struct{}, 2)
var username = regexp.MustCompile("^[a-z0-9_]{3,32}$")

func digest(r *http.Request, key string) []byte {
	c, err := r.Cookie(key)
	if err != nil {
		return nil
	}
	hash := sha256.Sum256([]byte(c.Value))
	return hash[:]
}
func (a *App) user(r *http.Request) (int64, string, error) {
	var id int64
	var name string
	err := a.db.QueryRow("SELECT users.id,name FROM sessions JOIN users ON users.id=user_id WHERE token=? AND expires>?", digest(r, a.cookie), time.Now().Unix()).Scan(&id, &name)
	return id, name, err
}
func (a *App) auth(w http.ResponseWriter, r *http.Request, action string) {
	if action == "sessions" || action == "revoke-others" {
		a.sessionAction(w, r, action)
		return
	}
	if action == "me" && r.Method == "GET" {
		_, name, err := a.user(r)
		if err != nil && err != sql.ErrNoRows {
			fail(w, 500)
			return
		}
		reply(w, 200, Object{"name": name, "registration": !a.closed})
		return
	}
	if r.Method != "POST" {
		fail(w, 405)
		return
	}
	cookie := &http.Cookie{Name: a.cookie, Path: "/api/", HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: -1}
	if a.secure {
		cookie.Path = "/"
		cookie.Secure = true
	}
	if action == "bind" || action == "confirm" {
		a.finishKey(w, r, action, cookie)
		return
	}
	if action == "register" && a.closed {
		fail(w, 403)
		return
	}
	if action == "logout" {
		if _, err := a.db.Exec("DELETE FROM sessions WHERE token=?", digest(r, a.cookie)); err != nil {
			fail(w, 500)
			return
		}
		http.SetCookie(w, cookie)
		reply(w, 200, struct{}{})
		return
	}
	if action != "login" && action != "register" && action != "enroll" {
		fail(w, 404)
		return
	}
	data, ok := body(w, r)
	if !ok {
		return
	}
	name, _ := data["name"].(string)
	name = strings.ToLower(name)
	password, _ := data["password"].(string)
	if len(data) != 2 || !validLogin(name) || utf8.RuneCountInString(password) < 12 || len(password) > 256 {
		fail(w, 422)
		return
	}
	if !a.limiter.allow(r, 30) {
		w.Header().Set("Retry-After", "60")
		fail(w, 429)
		return
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		fail(w, 429)
		return
	}
	var id int64
	salt := make([]byte, 16)
	want := make([]byte, 32)
	if action != "register" {
		err := a.db.QueryRow("SELECT id,salt,hash FROM users WHERE name=?", name).Scan(&id, &salt, &want)
		if err != nil && err != sql.ErrNoRows {
			fail(w, 500)
			return
		}
	} else {
		rand.Read(salt)
	}
	hash := argon2.IDKey([]byte(password), salt, 2, 19456, 1, 32)
	if action != "register" && (subtle.ConstantTimeCompare(hash, want) != 1 || id == 0) {
		fail(w, 401)
		return
	}
	if action != "register" {
		u, e := a.member(id)
		if e != nil {
			fail(w, 500)
			return
		}
		if action == "enroll" {
			uid, _, e := a.user(r)
			if !access.Passkeys || uid != id || e != nil || len(u.credentials) != 0 {
				fail(w, 403)
				return
			}
			a.beginKey(w, r, u, true)
			return
		}
		if len(u.credentials) > 0 {
			a.beginKey(w, r, u, false)
			return
		}
	}
	tx, err := a.db.Begin()
	if err != nil {
		fail(w, 500)
		return
	}
	defer tx.Rollback()
	if action == "register" {
		err = tx.QueryRow("INSERT INTO users(name,salt,hash) VALUES(?,?,?) ON CONFLICT(name) DO NOTHING RETURNING id", name, salt, hash).Scan(&id)
		if err == sql.ErrNoRows {
			fail(w, 409)
			return
		}
		if err != nil {
			fail(w, 500)
			return
		}
	}
	if action == "login" {
		var n int
		if tx.QueryRow("SELECT count(*) FROM passkeys WHERE user_id=?", id).Scan(&n) != nil || n != 0 {
			fail(w, 401)
			return
		}
	}
	a.issue(w, r, cookie, tx, id, name)
}
func (a *App) issue(w http.ResponseWriter, r *http.Request, cookie *http.Cookie, tx *sql.Tx, id int64, name string) {
	var err error
	token := make([]byte, 32)
	rand.Read(token)
	cookie.Value = hex.EncodeToString(token)
	cookie.MaxAge = 86400
	key := sha256.Sum256([]byte(cookie.Value))
	now := time.Now().Unix()
	if _, err = tx.Exec("DELETE FROM sessions WHERE expires<=? OR token=?", now, digest(r, a.cookie)); err != nil {
		fail(w, 500)
		return
	}
	if _, err = tx.Exec("INSERT INTO sessions VALUES(?,?,?)", key[:], id, now+86400); err != nil {
		fail(w, 500)
		return
	}
	ua := sha256.Sum256([]byte(r.UserAgent()))
	if _, err = tx.Exec("INSERT INTO clients VALUES(?,?,?)", key[:], ua[:], now); err != nil || tx.Commit() != nil {
		fail(w, 500)
		return
	}
	http.SetCookie(w, cookie)
	reply(w, 200, map[string]string{"name": name})
}
