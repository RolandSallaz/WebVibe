//go:build linux

package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	seccomp "github.com/elastic/go-seccomp-bpf"
	ll "github.com/landlock-lsm/go-landlock/landlock"
	"golang.org/x/sys/unix"
)

// Check the effective leaf cgroup before touching production data.
func requireLimits() error {
	if os.Geteuid() == 0 {
		return errors.New("run as an unprivileged user")
	}
	raw, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(line, "0::/") {
			continue
		}
		dir := filepath.Join("/sys/fs/cgroup", filepath.Clean(line[3:]))
		read := func(file string) string {
			b, _ := os.ReadFile(filepath.Join(dir, file))
			return strings.TrimSpace(string(b))
		}
		mem, _ := strconv.ParseInt(read("memory.max"), 10, 64)
		var quota, period int64
		fmt.Sscan(read("cpu.max"), &quota, &period)
		if mem <= 0 || mem > 512<<20 || quota <= 0 || period <= 0 || quota > period {
			return errors.New("require cgroup v2 memory.max <= 512 MiB and CPUQuota <= 100%")
		}
		return nil
	}
	return errors.New("missing cgroup v2")
}

func filter(acme bool) seccomp.Filter {
	blocked := []string{"execve", "execveat", "ptrace", "process_vm_writev", "process_vm_readv", "pidfd_getfd", "bpf", "perf_event_open", "mount", "umount2", "unshare", "setns", "io_uring_setup", "io_uring_enter", "io_uring_register", "memfd_create", "fchmod", "fchmodat", "fchown", "fchownat", "socketpair", "kill", "pidfd_send_signal", "open_by_handle_at"}
	if runtime.GOARCH == "amd64" {
		blocked = append(blocked, "chmod", "chown", "fork", "vfork")
	}
	group := seccomp.SyscallGroup{Action: seccomp.ActionErrno}
	if !acme {
		blocked = append(blocked, "socket", "connect")
	} else {
		// Only the socket type used by Go's TCP dialer. No UDP or Unix sockets.
		group.NamesWithCondtions = []seccomp.NameWithConditions{
			{Name: "socket", Conditions: seccomp.ArgumentConditions{{Argument: 1, Operation: seccomp.NotEqual, Value: unix.SOCK_STREAM | unix.SOCK_CLOEXEC | unix.SOCK_NONBLOCK}}},
			{Name: "socket", Conditions: seccomp.ArgumentConditions{{Argument: 0, Operation: seccomp.Equal, Value: unix.AF_UNIX}}},
		}
	}
	group.Names = blocked
	return seccomp.Filter{NoNewPrivs: true, Flag: seccomp.FilterFlagTSync, Policy: seccomp.Policy{DefaultAction: seccomp.ActionAllow, Syscalls: []seccomp.SyscallGroup{group}}}
}

func protect(dir string, acme bool) error      { return restrict(dir, true, acme, acme) }
func protectAgent(dir string, cert bool) error { return restrict(dir, false, true, cert) }
func restrict(dir string, database, acme, cert bool) error {
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return errors.New("unsupported sandbox architecture")
	}
	const rw = unix.LANDLOCK_ACCESS_FS_READ_FILE | unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_TRUNCATE
	var rules []ll.Rule
	if database {
		db := filepath.Join(dir, "app.sqlite")
		f, err := os.OpenFile(db+"-journal", os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
		if err != nil {
			return err
		}
		f.Close()
		rules = append(rules, ll.PathAccess(rw, db, db+"-journal"))
	}
	if cert {
		cache := filepath.Join(dir, "acme")
		if err := os.MkdirAll(cache, 0700); err != nil {
			return err
		}
		if info, err := os.Lstat(cache); err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
			return errors.New("private ACME directory required")
		}
		rules = append(rules, ll.PathAccess(rw|unix.LANDLOCK_ACCESS_FS_READ_DIR|unix.LANDLOCK_ACCESS_FS_MAKE_REG|unix.LANDLOCK_ACCESS_FS_REMOVE_FILE, cache))
	}
	if acme {
		rules = append(rules, ll.ConnectTCP(443), ll.ConnectTCP(53),
			ll.ROFiles("/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ssl/cert.pem", "/etc/pki/tls/certs/ca-bundle.crt").IgnoreIfMissing(),
			ll.RODirs("/etc/ssl/certs", "/etc/pki/ca-trust/extracted").IgnoreIfMissing())
		net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", address)
		}}
	}
	if err := ll.V6.Restrict(rules...); err != nil {
		return fmt.Errorf("Landlock ABI 6 required: %w", err)
	}
	if err := seccomp.LoadFilter(filter(acme)); err != nil {
		return fmt.Errorf("seccomp: %w", err)
	}
	return nil
}

func sandboxCheck(acme bool) error {
	if err := requireLimits(); err != nil {
		return err
	}
	// Parent removes the probe directory after the restricted process exits.
	dir := os.Getenv("WV_PROBE")
	if dir == "" {
		return errors.New("missing private probe directory")
	}
	a, err := openApp(dir)
	if err != nil {
		return err
	}
	defer a.db.Close()
	if err = protect(dir, acme); err != nil {
		return err
	}
	if _, err = a.db.Exec("CREATE TABLE sandbox_probe(n INTEGER); INSERT INTO sandbox_probe VALUES(1)"); err != nil {
		return err
	}
	if _, err = os.ReadFile("/etc/passwd"); !errors.Is(err, os.ErrPermission) {
		return errors.New("file read probe failed")
	}
	if err = os.WriteFile(filepath.Join(dir, "denied"), nil, 0600); !errors.Is(err, os.ErrPermission) {
		return errors.New("file write probe failed")
	}
	if fd, e := unix.Socket(unix.AF_INET, unix.SOCK_DGRAM, 0); e == nil {
		unix.Close(fd)
		return errors.New("socket probe failed")
	}
	return nil
}
