// Ephemeral localhost test certificate. Never install this into a system trust store.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"time"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}
func write(name, kind string, data []byte) {
	f, err := os.OpenFile(filepath.Join(os.Args[1], name), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	must(err)
	must(pem.Encode(f, &pem.Block{Type: kind, Bytes: data}))
	must(f.Close())
}
func main() {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(err)
	now := time.Now()
	cert := &x509.Certificate{SerialNumber: big.NewInt(123), DNSNames: []string{"localhost"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	must(err)
	raw, err := x509.MarshalECPrivateKey(key)
	must(err)
	write("test.pem", "CERTIFICATE", der)
	write("test.key", "EC PRIVATE KEY", raw)
}
