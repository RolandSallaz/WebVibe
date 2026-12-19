package main

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/go-webauthn/webauthn/protocol"
	wa "github.com/go-webauthn/webauthn/webauthn"
	"net/http"
	"net/url"
	"time"
)

//go:embed access.json
var accessData []byte

type fieldRule struct {
	Required bool
	Min      *int64
	Enum     []string
	Ref      string
	Kind     string
}
type accessPolicy struct {
	Rules    map[string]map[string]fieldRule
	Roles    map[string]map[string]string
	Email    bool
	Passkeys bool
}

var access accessPolicy

func init() {
	if json.Unmarshal(accessData, &access) != nil {
		panic("invalid access.json")
	}
	for name, grants := range access.Roles {
		if !safePath.MatchString(name) {
			panic("invalid role")
		}
		for model, mode := range grants {
			if !safePath.MatchString(model) || (mode != "manage" && mode != "read" && mode != "own") {
				panic("invalid grant")
			}
		}
	}
}

const identityTables = `
CREATE TABLE IF NOT EXISTS passkeys(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,handle BLOB UNIQUE NOT NULL,credential BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS challenges(token BLOB PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind TEXT NOT NULL,handle BLOB NOT NULL,data BLOB NOT NULL,expires INTEGER NOT NULL,binding BLOB);
CREATE TABLE IF NOT EXISTS roles(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS clients(token BLOB PRIMARY KEY REFERENCES sessions(token) ON DELETE CASCADE,agent BLOB NOT NULL,created INTEGER NOT NULL);`

type member struct {
	id          int64
	name        string
	handle      []byte
	credentials []wa.Credential
}

func (u member) WebAuthnID() []byte                   { return u.handle }
func (u member) WebAuthnName() string                 { return u.name }
func (u member) WebAuthnDisplayName() string          { return u.name }
func (u member) WebAuthnCredentials() []wa.Credential { return u.credentials }
func (a *App) member(id int64) (member, error) {
	var b []byte
	u := member{id: id}
	if err := a.db.QueryRow("SELECT name FROM users WHERE id=?", id).Scan(&u.name); err != nil {
		return u, err
	}
	err := a.db.QueryRow("SELECT handle,credential FROM passkeys WHERE user_id=?", id).Scan(&u.handle, &b)
	if err == sql.ErrNoRows {
		u.handle = make([]byte, 32)
		rand.Read(u.handle)
		return u, nil
	}
	if err != nil {
		return u, err
	}
	var c wa.Credential
	if err = json.Unmarshal(b, &c); err != nil {
		return u, err
	}
	u.credentials = []wa.Credential{c}
	return u, nil
}
func relying(r *http.Request) (*wa.WebAuthn, error) {
	origin := "https://" + r.Host
	u, e := url.Parse(origin)
	if e != nil || r.TLS == nil {
		return nil, errors.New("HTTPS required")
	}
	return wa.New(&wa.Config{RPID: u.Hostname(), RPDisplayName: "WebVibe", RPOrigins: []string{origin}, AuthenticatorSelection: protocol.AuthenticatorSelection{UserVerification: protocol.VerificationRequired}})
}
func (a *App) beginKey(w http.ResponseWriter, r *http.Request, u member, enroll bool) {
	rp, e := relying(r)
	if e != nil {
		fail(w, 403)
		return
	}
	var opts any
	var s *wa.SessionData
	var binding []byte
	kind := "confirm"
	if enroll {
		kind = "bind"
		binding = digest(r, a.cookie)
		opts, s, e = rp.BeginRegistration(u, wa.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired))
	} else {
		opts, s, e = rp.BeginLogin(u, wa.WithUserVerification(protocol.VerificationRequired))
	}
	if e != nil {
		fail(w, 403)
		return
	}
	b, e := json.Marshal(s)
	if e != nil {
		fail(w, 500)
		return
	}
	token := make([]byte, 32)
	rand.Read(token)
	value := hex.EncodeToString(token)
	k := sha256.Sum256([]byte(value))
	now := time.Now().Unix()
	if _, e = a.db.Exec("DELETE FROM challenges WHERE expires<=?", now); e != nil {
		fail(w, 500)
		return
	}
	if _, e = a.db.Exec("INSERT INTO challenges VALUES(?,?,?,?,?,?,?)", k[:], u.id, kind, u.handle, b, now+120, binding); e != nil {
		fail(w, 500)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "__Host-wv_challenge", Value: value, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, Path: "/", MaxAge: 120})
	reply(w, 202, Object{"ceremony": kind, "options": opts})
}
func (a *App) finishKey(w http.ResponseWriter, r *http.Request, kind string, cookie *http.Cookie) {
	rp, e := relying(r)
	if e != nil {
		fail(w, 403)
		return
	}
	var id int64
	var h, b, binding []byte
	var s wa.SessionData
	e = a.db.QueryRow("DELETE FROM challenges WHERE token=? AND kind=? AND expires>? RETURNING user_id,handle,data,binding", digest(r, "__Host-wv_challenge"), kind, time.Now().Unix()).Scan(&id, &h, &b, &binding)
	if e != nil || json.Unmarshal(b, &s) != nil {
		fail(w, 401)
		return
	}
	u, e := a.member(id)
	if e != nil {
		fail(w, 401)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 65536)
	var c *wa.Credential
	if kind == "bind" {
		uid, _, err := a.user(r)
		if err != nil || uid != id || string(binding) != string(digest(r, a.cookie)) || len(u.credentials) != 0 {
			fail(w, 403)
			return
		}
		u.handle = h
		c, e = rp.FinishRegistration(u, s, r)
	} else {
		c, e = rp.FinishLogin(u, s, r)
	}
	if e != nil || c == nil || !c.Flags.UserVerified || c.Authenticator.CloneWarning {
		fail(w, 401)
		return
	}
	data, e := json.Marshal(c)
	if e != nil {
		fail(w, 500)
		return
	}
	tx, e := a.db.Begin()
	if e != nil {
		fail(w, 500)
		return
	}
	defer tx.Rollback()
	if kind == "bind" {
		if _, e = tx.Exec("INSERT INTO passkeys VALUES(?,?,?)", id, h, data); e == nil {
			_, e = tx.Exec("DELETE FROM sessions WHERE user_id=?", id)
		}
	} else {
		_, e = tx.Exec("UPDATE passkeys SET credential=? WHERE user_id=?", data, id)
	}
	if e != nil {
		fail(w, 409)
		return
	}
	a.issue(w, r, cookie, tx, id, u.name)
}
func (a *App) sessionAction(w http.ResponseWriter, r *http.Request, op string) {
	id, name, e := a.user(r)
	if e != nil {
		fail(w, 401)
		return
	}
	token := digest(r, a.cookie)
	if op == "revoke-others" && r.Method == "POST" {
		if _, e = a.db.Exec("DELETE FROM sessions WHERE user_id=? AND token<>?", id, token); e != nil {
			fail(w, 500)
			return
		}
		w.WriteHeader(204)
		return
	}
	if op != "sessions" || r.Method != "GET" {
		fail(w, 405)
		return
	}
	rows, e := a.db.Query("SELECT s.token=s2.token,s.expires,c.agent FROM sessions s JOIN sessions s2 ON s2.token=? LEFT JOIN clients c ON c.token=s.token WHERE s.user_id=? AND s.expires>?", token, id, time.Now().Unix())
	if e != nil {
		fail(w, 500)
		return
	}
	defer rows.Close()
	list := []Object{}
	ua := sha256.Sum256([]byte(r.UserAgent()))
	for rows.Next() {
		var current bool
		var expires int64
		var agent []byte
		if rows.Scan(&current, &expires, &agent) != nil {
			fail(w, 500)
			return
		}
		list = append(list, Object{"current": current, "expires": expires, "agentChanged": current && len(agent) > 0 && string(agent) != string(ua[:])})
	}
	if rows.Err() != nil {
		fail(w, 500)
		return
	}
	reply(w, 200, Object{"name": name, "sessions": list})
}
