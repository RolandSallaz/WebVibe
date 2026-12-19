package main

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

type Object = map[string]any

func reply(w http.ResponseWriter, status int, v any) {
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int) { reply(w, status, Object{"status": status}) }
func body(w http.ResponseWriter, r *http.Request) (Object, bool) {
	typ, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || typ != "application/json" {
		fail(w, 415)
		return nil, false
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
	if err != nil {
		fail(w, 413)
		return nil, false
	}
	if !utf8.Valid(b) || !json.Valid(b) {
		fail(w, 400)
		return nil, false
	}
	d := json.NewDecoder(bytes.NewReader(b))
	d.UseNumber()
	token, _ := d.Token()
	if token != json.Delim('{') {
		fail(w, 400)
		return nil, false
	}
	obj := Object{}
	for d.More() {
		key, _ := d.Token()
		k := key.(string)
		if _, dup := obj[k]; dup {
			fail(w, 400)
			return nil, false
		}
		var v any
		if d.Decode(&v) != nil {
			fail(w, 400)
			return nil, false
		}
		obj[k] = v
	}
	return obj, true
}
func (a *App) api(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Method != "GET" && (r.Header.Get("Origin") != a.scheme()+r.Host || r.Header.Get("X-WebVibe") != "1") {
		fail(w, 403)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/"), "/")
	if len(parts) == 2 && parts[0] == "auth" {
		if parts[1] == "access" {
			a.roleAction(w, r)
			return
		}
		a.auth(w, r, parts[1])
		return
	}
	uid, _, err := a.user(r)
	if err != nil {
		fail(w, 401)
		return
	}
	perm := permission(a.role(uid), parts[0])
	if perm == "" || perm == "read" && r.Method != "GET" {
		fail(w, 403)
		return
	}
	fields, ok := a.models[parts[0]]
	if !ok || len(parts) > 2 {
		fail(w, 404)
		return
	}
	// Only schema identifiers enter SQL. Every request value is bound.
	table := "\"wv_" + parts[0] + "\""
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	cols := make([]string, len(keys))
	for i, k := range keys {
		cols[i] = "\"" + k + "\""
	}
	names := strings.Join(cols, ",")
	single := len(parts) == 2
	args := []any{uid}
	where := " WHERE owner_id=?"
	if (perm == "manage" || perm == "read") && r.Method != "POST" {
		where = " WHERE 1=1"
		args = nil
	}
	if single {
		id, e := strconv.ParseInt(parts[1], 10, 64)
		if e != nil || id < 1 {
			fail(w, 404)
			return
		}
		where += " AND id=?"
		args = append(args, id)
	}
	if r.Method == "GET" {
		if !single {
			if cursor := r.URL.Query().Get("before"); cursor != "" {
				n, e := strconv.ParseInt(cursor, 10, 64)
				if e != nil || n < 1 {
					fail(w, 400)
					return
				}
				where += " AND id<?"
				args = append(args, n)
			}
			where += " ORDER BY id DESC LIMIT 100"
		}
		rows, err := a.db.Query("SELECT id,"+names+" FROM "+table+where, args...)
		if err != nil {
			fail(w, 500)
			return
		}
		defer rows.Close()
		list := []Object{}
		for rows.Next() {
			var id int64
			values := make([]any, len(keys))
			scan := []any{&id}
			for i := range keys {
				scan = append(scan, &values[i])
			}
			if rows.Scan(scan...) != nil {
				fail(w, 500)
				return
			}
			item := Object{"id": id}
			for i, k := range keys {
				item[k] = values[i]
				if fields[k] == "boolean" {
					item[k] = values[i] == int64(1)
				}
			}
			list = append(list, item)
		}
		if rows.Err() != nil {
			fail(w, 500)
			return
		}
		if !single {
			reply(w, 200, list)
		} else if len(list) == 0 {
			fail(w, 404)
		} else {
			reply(w, 200, list[0])
		}
		return
	}
	query := "DELETE FROM " + table + where
	if (!single && r.Method == "POST") || (single && r.Method == "PUT") {
		obj, ok := body(w, r)
		if !ok {
			return
		}
		if len(obj) != len(keys) {
			fail(w, 422)
			return
		}
		vals := []any{}
		for _, k := range keys {
			v := obj[k]
			switch fields[k] {
			case "integer":
				number, ok := v.(json.Number)
				n, e := number.Int64()
				if !ok || e != nil || n < -9007199254740991 || n > 9007199254740991 {
					fail(w, 422)
					return
				}
				v = n
			case "text":
				s, ok := v.(string)
				if !ok || len(s) > 4096 {
					fail(w, 422)
					return
				}
			case "boolean":
				if _, ok := v.(bool); !ok {
					fail(w, 422)
					return
				}
			default:
				fail(w, 500)
				return
			}
			if !a.allowedValue(uid, parts[0], k, v) {
				fail(w, 422)
				return
			}
			vals = append(vals, v)
		}
		if !single {
			res, err := a.db.Exec("INSERT INTO "+table+" (owner_id,"+names+") VALUES (?"+strings.Repeat(",?", len(keys))+")", append(args, vals...)...)
			if err != nil {
				fail(w, 500)
				return
			}
			id, _ := res.LastInsertId()
			reply(w, 201, Object{"id": id})
			return
		}
		query = "UPDATE " + table + " SET " + strings.Join(cols, "=?,") + "=?" + where
		args = append(vals, args...)
	} else if !single || r.Method != "DELETE" {
		fail(w, 405)
		return
	}
	res, err := a.db.Exec(query, args...)
	if err != nil {
		fail(w, 500)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		fail(w, 404)
		return
	}
	w.WriteHeader(204)
}
