package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"golang.org/x/crypto/acme"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

func TestACMEPolicy(t *testing.T) {
	t.Setenv("WV_DATA", filepath.Join(t.TempDir(), "private"))
	t.Setenv("WV_ORIGIN", "https://site.example")
	t.Setenv("WV_BIND", "0.0.0.0")
	t.Setenv("WV_LISTEN_PORT", "8443")
	t.Setenv("WV_REGISTRATION", "closed")
	for _, k := range []string{"WV_TLS_CERT", "WV_TLS_KEY", "WV_TLS_CA", "WV_ACME_AGREE"} {
		t.Setenv(k, "")
	}
	t.Setenv("WV_ACME_EMAIL", "operator@example.org")
	if _, e := config(); e == nil {
		t.Fatal("missing consent")
	}
	t.Setenv("WV_ACME_AGREE", "yes")
	p, e := config()
	if e != nil {
		t.Fatal(e)
	}
	if p.addr != "0.0.0.0:8443" {
		t.Fatal(p.addr)
	}
	if p.tls.MinVersion != tls.VersionTLS13 || p.tls.GetCertificate == nil {
		t.Fatal("TLS config")
	}
	if _, e = p.tls.GetCertificate(&tls.ClientHelloInfo{ServerName: "unrelated.example"}); e == nil {
		t.Fatal("unexpected host")
	}
	t.Setenv("WV_TLS_KEY", "other")
	if _, e = config(); e == nil {
		t.Fatal("mixed modes")
	}
}

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && (os.Args[1] == "cert-agent" || os.Args[1] == "api-agent") {
		main()
		return
	}
	os.Exit(m.Run())
}

// An isolated ACME directory signs a deliberately short initial certificate.
// The second order must come from the manager's automatic renewal timer.
func TestACMEIssueRenewAndReload(t *testing.T) {
	dir := t.TempDir()
	if e := os.Chmod(dir, 0700); e != nil {
		t.Fatal(e)
	}
	const host = "site.example"
	m := autoManager(host, "operator@example.org", dir)
	key, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	var issued, nonce atomic.Int32
	var validated atomic.Bool
	var cert atomic.Value
	ca := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host
		w.Header().Set("Replay-Nonce", strconv.Itoa(int(nonce.Add(1))))
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/":
			fmt.Fprintf(w, `{"newNonce":"%s/nonce","newAccount":"%s/account","newOrder":"%s/order"}`, base, base, base)
		case "/nonce":
			w.WriteHeader(200)
		case "/account":
			w.Header().Set("Location", base+"/account/1")
			w.WriteHeader(201)
			fmt.Fprint(w, `{"status":"valid"}`)
		case "/order", "/order/1":
			status := "ready"
			w.Header().Set("Location", base+"/order/1")
			if r.URL.Path == "/order" {
				w.WriteHeader(201)
				validated.Store(false)
				status = "pending"
			}
			fmt.Fprintf(w, `{"status":"%s","authorizations":["%s/auth"],"finalize":"%s/final"}`, status, base, base)
		case "/auth":
			status := "pending"
			if validated.Load() {
				status = "valid"
			}
			fmt.Fprintf(w, `{"status":"%s","identifier":{"type":"dns","value":"site.example"},"challenges":[{"type":"tls-alpn-01","url":"%s/token","token":"testchallenge","status":"pending"}]}`, status, base)
		case "/token":
			proof, e := m.GetCertificate(&tls.ClientHelloInfo{ServerName: host, SupportedProtos: []string{acme.ALPNProto}})
			if e != nil || proof == nil {
				t.Error("missing TLS-ALPN proof")
				w.WriteHeader(400)
				return
			}
			validated.Store(true)
			fmt.Fprint(w, `{"status":"valid","type":"tls-alpn-01"}`)
		case "/final":
			var req struct{ Payload string }
			var body struct{ CSR string }
			json.NewDecoder(r.Body).Decode(&req)
			b, _ := base64.RawURLEncoding.DecodeString(req.Payload)
			json.Unmarshal(b, &body)
			raw, _ := base64.RawURLEncoding.DecodeString(body.CSR)
			csr, e := x509.ParseCertificateRequest(raw)
			if e != nil || csr.CheckSignature() != nil {
				t.Error("invalid CSR")
				w.WriteHeader(400)
				return
			}
			n := issued.Add(1)
			now := time.Now()
			expiry := now.Add(90 * 24 * time.Hour)
			if n == 1 {
				expiry = now.Add(20 * time.Second)
			}
			leaf := &x509.Certificate{SerialNumber: big.NewInt(int64(n)), NotBefore: now.Add(-time.Minute), NotAfter: expiry, DNSNames: csr.DNSNames}
			der, e := x509.CreateCertificate(rand.Reader, leaf, leaf, csr.PublicKey, key)
			if e != nil {
				t.Error(e)
				w.WriteHeader(400)
				return
			}
			cert.Store(der)
			fmt.Fprintf(w, `{"status":"valid","certificate":"%s/cert"}`, base)
		case "/cert":
			w.Header().Set("Content-Type", "application/pem-certificate-chain")
			pem.Encode(w, &pem.Block{Type: "CERTIFICATE", Bytes: cert.Load().([]byte)})
		default:
			t.Errorf("unexpected endpoint %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer ca.Close()
	m.Client = &acme.Client{DirectoryURL: ca.URL + "/", HTTPClient: ca.Client()}
	hello := &tls.ClientHelloInfo{ServerName: host, SignatureSchemes: []tls.SignatureScheme{tls.ECDSAWithP256AndSHA256}, SupportedCurves: []tls.CurveID{tls.CurveP256}, CipherSuites: []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256}}
	if _, err := m.GetCertificate(hello); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		current, err := m.GetCertificate(hello)
		if err != nil {
			t.Fatal(err)
		}
		if current.Leaf.SerialNumber.Int64() == 2 {
			next := autoManager(host, "operator@example.org", dir)
			next.Client = m.Client
			cached, err := next.GetCertificate(hello)
			if err != nil || cached.Leaf.SerialNumber.Int64() != 2 || issued.Load() != 2 {
				t.Fatal("cache not reused")
			}
			if runtime.GOOS != "linux" || os.Getenv("WV_TEST_SANDBOX") == "1" {
				for _, key := range []string{"WV_TLS_KEY", "WV_TLS_CERT", "WV_TLS_CA", "WV_BIND", "WV_LISTEN_PORT", "WV_REGISTRATION"} {
					t.Setenv(key, "")
				}
				t.Setenv("WV_ACME_AGREE", "yes")
				t.Setenv("WV_DATA", dir)
				t.Setenv("WV_ORIGIN", "https://"+host)
				t.Setenv("WV_ACME_EMAIL", "operator@example.org")
				c, e := startAgent("cert-agent")
				if e != nil {
					t.Fatal(e)
				}
				defer c.in.Close()
				pair, e := c.certificate(hello)
				if e != nil || !bytes.Equal(pair.Certificate[0], cached.Certificate[0]) || pair.PrivateKey == nil {
					t.Fatal("agent cache transfer", e)
				}
				broker, e := startAgent("api-agent")
				if e != nil {
					t.Fatal(e)
				}
				defer broker.in.Close()
				if _, e = broker.call(request{URL: "https://127.0.0.1"}); e == nil {
					t.Fatal("unexpected network access")
				}
			}
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("automatic renewal did not finish")
}
