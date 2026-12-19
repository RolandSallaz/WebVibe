package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type guardSample struct {
	Group      *groupUsage `json:"group,omitempty"`
	At         int64       `json:"at"`
	PID        int         `json:"pid"`
	Guard      int         `json:"guard"`
	CPU        int64       `json:"cpuPct"`
	RSS        int64       `json:"rssKiB"`
	Children   int         `json:"children"`
	TCP        int         `json:"tcp"`
	Signals    []string    `json:"signals"`
	Quarantine bool        `json:"quarantine"`
}

func (s *guardSample) decide(binary, config, child, network bool) {
	s.Signals = []string{}
	for i, b := range []bool{binary, config, child, network} {
		if b {
			s.Signals = append(s.Signals, []string{"binary", "config", "child", "outbound"}[i])
		}
	}
	s.Quarantine = len(s.Signals) >= 2
	if s.CPU >= 90 {
		s.Signals = append(s.Signals, "cpu")
	}
	if s.RSS >= 400*1024 {
		s.Signals = append(s.Signals, "memory")
	}
}
func changed(file, expected string) bool {
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 256<<20 {
		return true
	}
	f, err := os.Open(file)
	if err != nil {
		return true
	}
	defer f.Close()
	h := sha256.New()
	_, err = io.Copy(h, f)
	return err != nil || fmt.Sprintf("%x", h.Sum(nil)) != expected
}
func readProc(file string) string { b, _ := os.ReadFile(file); return string(b) }

// Linux procfs supplies CPU ticks in USER_HZ (100 on amd64 and arm64).
func (s *guardSample) metrics(last int64, elapsed time.Duration, port int) (int64, bool, bool) {
	base := fmt.Sprintf("/proc/%d/", s.PID)
	stat := readProc(base + "stat")
	fields := strings.Fields(stat[strings.LastIndex(stat, ")")+1:])
	if len(fields) < 13 {
		return -1, false, false
	}
	u, _ := strconv.ParseInt(fields[11], 10, 64)
	v, _ := strconv.ParseInt(fields[12], 10, 64)
	if last >= 0 && elapsed > 0 {
		s.CPU = int64(float64(u+v-last) / elapsed.Seconds())
	}
	for _, l := range strings.Split(readProc(base+"status"), "\n") {
		if strings.HasPrefix(l, "VmRSS:") {
			fmt.Sscan(l[6:], &s.RSS)
		}
	}
	tasks, _ := os.ReadDir(base + "task")
	for _, t := range tasks {
		s.Children += len(strings.Fields(readProc(base + "task/" + t.Name() + "/children")))
	}
	fds, e := os.ReadDir(base + "fd")
	if e != nil {
		return u + v, false, false
	}
	sockets := map[string]bool{}
	for _, fd := range fds {
		target, _ := os.Readlink(base + "fd/" + fd.Name())
		if strings.HasPrefix(target, "socket:[") {
			sockets[strings.TrimSuffix(target[8:], "]")] = true
		}
	}
	outbound, visible := false, false
	for _, table := range []string{"tcp", "tcp6"} {
		raw := readProc(base + "net/" + table)
		if raw != "" {
			visible = true
		}
		for _, l := range strings.Split(raw, "\n") {
			x := strings.Fields(l)
			if len(x) < 10 || !sockets[x[9]] || x[3] == "0A" {
				continue
			}
			s.TCP++
			if !strings.HasSuffix(x[1], fmt.Sprintf(":%04X", port)) {
				outbound = true
			}
		}
	}
	return u + v, outbound, visible
}
func publish(dir string, s guardSample, event bool) error {
	b, _ := json.Marshal(s)
	file := filepath.Join(dir, "guard.json")
	if err := os.WriteFile(file+".tmp", b, 0600); err != nil {
		return err
	}
	if err := os.Rename(file+".tmp", file); err != nil {
		return err
	}
	if !event {
		return nil
	}
	file = filepath.Join(dir, "events.jsonl")
	if st, e := os.Stat(file); e == nil && st.Size() > 65536 {
		if err := os.Rename(file, file+".1"); err != nil {
			return err
		}
	}
	f, e := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	_, e = f.Write(append(b, '\n'))
	return e
}

// The parent owns the child handle. Never signal a PID from a state file.
func guard() error {
	if err := requireLimits(); err != nil {
		return err
	}
	dir := os.Getenv("WV_CONTROL")
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	check := func() (bool, bool) {
		return changed(exe, os.Getenv("WV_BINARY")), changed(filepath.Join(dir, "runtime.json"), os.Getenv("WV_CONFIG"))
	}
	if a, b := check(); a || b {
		return errors.New("untrusted release")
	}
	p, err := config()
	if err != nil {
		return err
	}
	port, _ := strconv.Atoi(p.addr[strings.LastIndex(p.addr, ":")+1:])
	allowed := 0
	if os.Getenv("WV_ACME_EMAIL") != "" {
		allowed++
	}
	if len(policy.Allow) > 0 {
		allowed++
	}
	ref, vault, keyFile := os.Getenv("WV_ALERT"), os.Getenv("WV_VAULT"), os.Getenv("WV_VAULT_KEY")
	hook, err := webhook()
	if err != nil {
		return err
	}
	for _, k := range []string{"WV_ALERT", "WV_VAULT", "WV_VAULT_KEY"} {
		os.Unsetenv(k)
	}
	var history trend
	var sent time.Time
	cmd := exec.Command(exe, "serve")
	cmd.Stderr = os.Stderr
	life, e := cmd.StdinPipe()
	if e != nil {
		return e
	}
	defer life.Close()
	if err = cmd.Start(); err != nil {
		return err
	}
	defer os.WriteFile(filepath.Join(dir, "stopped"), nil, 0600)
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	last, prev, prior := int64(-1), time.Now(), ""
	for {
		now := time.Now()
		s := guardSample{At: now.Unix(), PID: cmd.Process.Pid, Guard: os.Getpid(), CPU: -1, RSS: -1}
		var outbound, visible bool
		if runtime.GOOS == "linux" {
			last, outbound, visible = s.metrics(last, now.Sub(prev), port)
		}
		prev = now
		a, b := check()
		s.decide(a, b, s.Children > allowed, outbound)
		history.observe(&s, outbound)
		if runtime.GOOS == "linux" {
			s.group(exe)
		}
		if ref != "" {
			var e error
			hook, e = loadHook(ref, vault, keyFile)
			if e != nil {
				hook = ""
				s.Signals = append(s.Signals, "alert-unavailable")
			}
		}
		if !visible {
			s.Signals = append(s.Signals, "limited")
		}
		key := fmt.Sprint(s.Signals)
		if hook != "" && !s.Quarantine && len(s.Signals) > 0 && key != prior && time.Since(sent) > time.Minute {
			sent = now
			go notify(hook, s)
		}
		err = publish(dir, s, key != prior)
		prior = key
		if err != nil || s.Quarantine {
			cmd.Process.Kill()
			<-done
			if err != nil {
				return err
			}
			err = os.WriteFile(filepath.Join(dir, "quarantine"), []byte(key), 0600)
			if hook != "" {
				notify(hook, s)
			}
			return err
		}
		select {
		case err = <-done:
			return err
		case <-tick.C:
		}
	}
}

type groupUsage struct {
	Memory    int64 `json:"bytes"`
	CPU       int64 `json:"cpuUsec"`
	Processes int   `json:"processes"`
	Other     int   `json:"other"`
}

func (s *guardSample) group(exe string) {
	for _, line := range strings.Split(readProc("/proc/self/cgroup"), "\n") {
		if !strings.HasPrefix(line, "0::/") {
			continue
		}
		root := filepath.Join("/sys/fs/cgroup", filepath.Clean(line[3:]))
		g := new(groupUsage)
		if _, e := fmt.Sscan(readProc(filepath.Join(root, "memory.current")), &g.Memory); e != nil {
			continue
		}
		for _, l := range strings.Split(readProc(filepath.Join(root, "cpu.stat")), "\n") {
			if strings.HasPrefix(l, "usage_usec ") {
				fmt.Sscan(l[11:], &g.CPU)
			}
		}
		pids := strings.Fields(readProc(filepath.Join(root, "cgroup.procs")))
		g.Processes = len(pids)
		for _, pid := range pids {
			path, e := os.Readlink("/proc/" + pid + "/exe")
			if e == nil && path != exe {
				g.Other++
			}
		}
		s.Group = g
		if g.Other > 0 {
			s.Signals = append(s.Signals, "shared-cgroup")
		}
		if g.Memory >= 460<<20 {
			s.Signals = append(s.Signals, "group-memory")
		}
		if requireLimits() != nil {
			s.Signals = append(s.Signals, "limits-changed")
		}
		status := readProc(fmt.Sprintf("/proc/%d/status", s.PID))
		if s.RSS >= 0 && s.CPU >= 0 && (!strings.Contains(status, "Seccomp:\t2") || !strings.Contains(status, "NoNewPrivs:\t1")) {
			s.Signals = append(s.Signals, "sandbox-unconfirmed")
		}
		return
	}
}
