package main

import (
	"errors"
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestLinuxSandbox(t *testing.T) {
	if os.Getenv("WV_TEST_SANDBOX") != "1" {
		t.Skip("run in a disposable Linux cgroup with WV_TEST_SANDBOX=1")
	}
	if os.Getenv("WV_CHILD") != "" {
		acme := os.Getenv("WV_CHILD") == "acme"
		if err := sandboxCheck(acme); err != nil {
			t.Fatal(err)
		}
		// A nonexistent executable must be rejected by seccomp before path lookup.
		if err := unix.Exec("/nonexistent-wv-probe", nil, nil); !errors.Is(err, unix.EPERM) {
			t.Fatal("exec not filtered", err)
		}
		fd, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM|unix.SOCK_CLOEXEC|unix.SOCK_NONBLOCK, 0)
		if acme {
			if err != nil {
				t.Fatal(err)
			}
			defer unix.Close(fd)
			if err = unix.Connect(fd, &unix.SockaddrInet4{Port: 9999, Addr: [4]byte{127, 0, 0, 1}}); !errors.Is(err, unix.EACCES) {
				t.Fatal("TCP policy", err)
			}
			if err = os.WriteFile(filepath.Join(os.Getenv("WV_PROBE"), "acme", "test"), []byte("ok"), 0600); err != nil {
				t.Fatal(err)
			}
		} else if !errors.Is(err, unix.EPERM) {
			t.Fatalf("socket not blocked: %v", err)
		}
		return
	}
	for _, mode := range []string{"pem", "acme"} {
		cmd := exec.Command(os.Args[0], "-test.run=^TestLinuxSandbox$", "-test.v")
		cmd.Env = append(os.Environ(), "WV_CHILD="+mode, "WV_PROBE="+t.TempDir())
		out, err := cmd.CombinedOutput()
		t.Log(mode, string(out))
		if err != nil {
			t.Error(err)
		}
	}
}
