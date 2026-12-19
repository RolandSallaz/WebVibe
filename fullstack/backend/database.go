package main

import (
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/json"
	"fmt"
	_ "modernc.org/sqlite"
	"os"
	"path/filepath"
	"strings"
)

//go:embed migrations/*.json
var history embed.FS

type Models map[string]map[string]string
type Migration struct {
	Models Models
	SQL    []string
}
type App struct {
	broker         *pipeClient
	db             *sql.DB
	models         Models
	cookie         string
	limiter        limiter
	traffic        limiter
	secure, closed bool
}

const base = `
CREATE TABLE IF NOT EXISTS versions(version INTEGER PRIMARY KEY, checksum BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, salt BLOB NOT NULL, hash BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token BLOB PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS expiry ON sessions(expires);`

func migrate(db *sql.DB, scripts [][]byte) (Models, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(base + identityTables); err != nil {
		return nil, err
	}
	var count int
	if err = tx.QueryRow("SELECT count(*) FROM versions").Scan(&count); err != nil {
		return nil, err
	}
	if count > len(scripts) {
		return nil, fmt.Errorf("database newer than application")
	}
	var m Migration
	for i, b := range scripts {
		b = []byte(strings.ReplaceAll(string(b), "\r\n", "\n"))
		sum := sha256.Sum256(b)
		if err = json.Unmarshal(b, &m); err != nil {
			return nil, err
		}
		if i < count {
			var ok int
			if tx.QueryRow("SELECT 1 FROM versions WHERE version=? AND checksum=?", i+1, sum[:]).Scan(&ok) != nil {
				return nil, fmt.Errorf("migration %d changed", i+1)
			}
			continue
		}
		for _, q := range m.SQL {
			if _, err = tx.Exec(q); err != nil {
				return nil, fmt.Errorf("migration %d: %w", i+1, err)
			}
		}
		if _, err = tx.Exec("INSERT INTO versions VALUES(?,?)", i+1, sum[:]); err != nil {
			return nil, err
		}
	}
	return m.Models, tx.Commit()
}

func openApp(dir string) (*App, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "app.sqlite"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	fail := func(err error) (*App, error) { db.Close(); return nil, err }
	if _, err = db.Exec("PRAGMA journal_mode=PERSIST; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000"); err != nil {
		return fail(err)
	}
	entries, err := history.ReadDir("migrations")
	if err != nil {
		return fail(err)
	}
	var scripts [][]byte
	for i, e := range entries {
		if e.Name() != fmt.Sprintf("%04d.json", i+1) {
			return fail(fmt.Errorf("missing migration %d", i+1))
		}
		b, err := history.ReadFile("migrations/" + e.Name())
		if err != nil {
			return fail(err)
		}
		scripts = append(scripts, b)
	}
	models, err := migrate(db, scripts)
	if err != nil {
		return fail(err)
	}
	return &App{db: db, models: models, cookie: "wv_session"}, nil
}
