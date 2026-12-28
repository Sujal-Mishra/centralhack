package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"
)

// On Vercel the certificate is a setting, often pasted on one line, and there are no secret files.
func TestVercelDatabaseAddress(t *testing.T) {
	onVercel = true
	defer func() { onVercel = false }()
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	c := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour), IsCA: true}
	der, err := x509.CreateCertificate(rand.Reader, c, c, pub, key)
	if err != nil {
		t.Fatal(err)
	}
	cert := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	address := "postgres://a.b:c%40d@x.pooler.supabase.com:6543/postgres?sslmode=verify-full&sslrootcert=/run/secrets/supabase_ca"
	for name, value := range map[string]string{"as it is": cert, "on one line": strings.ReplaceAll(cert, "\n", `\n`)} {
		t.Setenv("SUPABASE_CA", value)
		got, err := parseDB(address)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		tls := got.ConnConfig.TLSConfig
		if tls == nil || tls.InsecureSkipVerify || tls.ServerName != "x.pooler.supabase.com" || tls.RootCAs == nil || got.ConnConfig.Password != "c@d" || len(got.ConnConfig.Fallbacks) != 0 {
			t.Errorf("%s: the server's certificate would not be checked", name)
		}
	}
	t.Setenv("SUPABASE_CA", "")
	if _, err := parseDB(address); err == nil {
		t.Error("started without the certificate")
	}
}
