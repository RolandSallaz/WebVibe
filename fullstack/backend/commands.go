package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

func command(dir string, args []string) error {
	out := json.NewEncoder(os.Stdout)
	entries, err := history.ReadDir("migrations")
	if err != nil {
		return err
	}
	op := strings.Join(args, " ")
	if op == "db status" {
		file := filepath.Join(dir, "app.sqlite")
		count := 0
		if _, err := os.Stat(file); err == nil {
			db, err := sql.Open("sqlite", file)
			if err != nil {
				return err
			}
			defer db.Close()
			if err = db.QueryRow("SELECT count(*) FROM versions").Scan(&count); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
		return out.Encode(Object{"applied": count, "available": len(entries), "pending": len(entries) - count})
	}
	a, err := openApp(dir)
	if err != nil {
		return err
	}
	defer a.db.Close()
	if len(args) == 4 && args[0] == "users" && args[1] == "role" && validLogin(args[2]) {
		role := args[3]
		if _, ok := access.Roles[role]; !ok && role != "-" {
			return fmt.Errorf("unknown role")
		}
		tx, e := a.db.Begin()
		if e != nil {
			return e
		}
		defer tx.Rollback()
		var id int64
		if e = tx.QueryRow("SELECT id FROM users WHERE name=?", args[2]).Scan(&id); e != nil {
			return e
		}
		if _, e = tx.Exec("DELETE FROM roles WHERE user_id=?", id); e != nil {
			return e
		}
		if role != "-" {
			if _, e = tx.Exec("INSERT INTO roles VALUES(?,?)", id, role); e != nil {
				return e
			}
		}
		if _, e = tx.Exec("DELETE FROM sessions WHERE user_id=?", id); e != nil {
			return e
		}
		if _, e = tx.Exec("DELETE FROM challenges WHERE user_id=?", id); e != nil {
			return e
		}
		if e = tx.Commit(); e != nil {
			return e
		}
		return out.Encode(Object{"ok": true})
	}
	switch op {
	case "db migrate":
		return out.Encode(Object{"applied": len(entries)})
	case "users list":
		rows, err := a.db.Query("SELECT name FROM users ORDER BY name")
		if err != nil {
			return err
		}
		defer rows.Close()
		names := []string{}
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				return err
			}
			names = append(names, name)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return out.Encode(names)
	}
	if len(args) == 3 && args[0] == "users" && args[1] == "revoke" && validLogin(args[2]) {
		res, err := a.db.Exec("DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE name=?)", args[2])
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		return out.Encode(Object{"revoked": n})
	}
	if op != "users create" && !(len(args) == 3 && args[0] == "api" && regexp.MustCompile("^[a-z][a-z0-9_]*(/[0-9]+)?$").MatchString(args[2])) {
		return fmt.Errorf("unknown command")
	}
	// Execute the normal HTTP policy locally. No listening socket or cookie file.
	var input struct {
		Name     string
		Password string
		Data     Object
	}
	buf, err := io.ReadAll(io.LimitReader(os.Stdin, 70001))
	if err != nil || len(buf) > 70000 || json.Unmarshal(buf, &input) != nil {
		return fmt.Errorf("expected JSON on stdin")
	}
	h := a.handler("127.0.0.1")
	var cookie *http.Cookie
	send := func(method, path string, data Object) *httptest.ResponseRecorder {
		var b []byte
		if method == http.MethodPost || method == http.MethodPut {
			b, _ = json.Marshal(data)
		}
		r := httptest.NewRequest(method, "http://127.0.0.1/api/"+path, bytes.NewReader(b))
		r.Header.Set("Origin", "http://127.0.0.1")
		r.Header.Set("X-WebVibe", "1")
		r.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	action := "login"
	if op == "users create" {
		action = "register"
	}
	result := send("POST", "auth/"+action, Object{"name": input.Name, "password": input.Password})
	if result.Code != 200 {
		return fmt.Errorf("authentication status %d", result.Code)
	}
	cookie = result.Result().Cookies()[0]
	defer send("POST", "auth/logout", nil)
	if action == "login" {
		result = send(args[1], args[2], input.Data)
	}
	if result.Code >= 400 {
		return fmt.Errorf("API status %d", result.Code)
	}
	if result.Code == 204 {
		return out.Encode(Object{"ok": true})
	}
	_, err = os.Stdout.Write(result.Body.Bytes())
	return err
}
