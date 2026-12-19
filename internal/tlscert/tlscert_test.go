package tlscert

import (
	"crypto/x509"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)

func hosts(t *testing.T, in ...string) []Host {
	t.Helper()
	h, err := ParseHosts(in)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func readCert(t *testing.T, path string) *x509.Certificate {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	blk, _ := pem.Decode(b)
	if blk == nil || blk.Type != "CERTIFICATE" {
		t.Fatalf("%s: no PEM certificate", path)
	}
	c, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestParseHosts(t *testing.T) {
	for _, c := range []struct {
		in   string
		name string
		ip   string
		port string
	}{
		{"localhost", "localhost", "", ""},
		{"Game.LAN.", "game.lan", "", ""},
		{"game.lan:8443", "game.lan", "", "8443"},
		{"192.168.1.20", "", "192.168.1.20", ""},
		{"192.168.1.20:8080", "", "192.168.1.20", "8080"},
		{"::1", "", "::1", ""},
		{"[::1]:8443", "", "::1", "8443"},
		{"[fd00::5]", "", "fd00::5", ""},
	} {
		h, err := ParseHost(c.in)
		if err != nil {
			t.Errorf("ParseHost(%q): %v", c.in, err)
			continue
		}
		ip := ""
		if h.IP != nil {
			ip = h.IP.String()
		}
		if h.Name != c.name || ip != c.ip || h.Port != c.port {
			t.Errorf("ParseHost(%q) = %+v, want name %q ip %q port %q", c.in, h, c.name, c.ip, c.port)
		}
	}
	for _, bad := range []string{"", "host:", "host:http", "host:70000", "a b", "https://game.lan", "[::1", "game.lan/x"} {
		if _, err := ParseHost(bad); err == nil {
			t.Errorf("ParseHost(%q): no error", bad)
		}
	}
	// CSV entries (the env var) split, duplicates dropped, order kept.
	got := hosts(t, "a.lan,10.0.0.2", " a.lan ", "10.0.0.2:9")
	if len(got) != 2 || got[0].Name != "a.lan" || got[1].IP.String() != "10.0.0.2" || got[1].Port != "" {
		t.Fatalf("ParseHosts: %+v", got)
	}
}

func TestURLs(t *testing.T) {
	got := URLs(hosts(t, "localhost", "game.lan:9443", "[::1]", "10.0.0.2"), ":8443")
	want := []string{"https://localhost:8443/", "https://game.lan:9443/", "https://[::1]:8443/", "https://10.0.0.2:8443/"}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("URLs: %q, want %q", got, want)
	}
	if got := URLs(hosts(t, "game.lan"), "0.0.0.0:443"); got[0] != "https://game.lan/" {
		t.Fatalf("port 443: %q", got)
	}
}

func TestEnsureMakesCAAndServerCert(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "certs")
	r, err := Ensure(dir, hosts(t, "localhost", "127.0.0.1", "::1", "game.lan:8443"), t0)
	if err != nil {
		t.Fatal(err)
	}
	if r.CA != "made" || r.Server != "made" {
		t.Fatalf("first run: CA %q server %q", r.CA, r.Server)
	}
	ca, srv := readCert(t, r.CAFile), readCert(t, r.CertFile)
	if !ca.IsCA || !ca.BasicConstraintsValid || ca.KeyUsage&x509.KeyUsageCertSign == 0 {
		t.Fatalf("CA: IsCA %v usage %v", ca.IsCA, ca.KeyUsage)
	}
	if d := ca.NotAfter.Sub(t0); d < 9*365*24*time.Hour || d > 11*365*24*time.Hour {
		t.Fatalf("CA valid %v, want ~10 years", d)
	}
	if srv.IsCA || srv.PublicKeyAlgorithm != x509.ECDSA {
		t.Fatalf("server: IsCA %v key %v", srv.IsCA, srv.PublicKeyAlgorithm)
	}
	if d := srv.NotAfter.Sub(t0); d > 397*24*time.Hour || d < 396*24*time.Hour {
		t.Fatalf("server valid %v, want 397 days", d)
	}
	if len(srv.ExtKeyUsage) != 1 || srv.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth {
		t.Fatalf("server ext key usage %v", srv.ExtKeyUsage)
	}
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	for _, name := range []string{"localhost", "127.0.0.1", "::1", "game.lan"} {
		if _, err := srv.Verify(x509.VerifyOptions{DNSName: name, Roots: pool, CurrentTime: t0}); err != nil {
			t.Errorf("server cert for %s: %v", name, err)
		}
	}
	if _, err := srv.Verify(x509.VerifyOptions{DNSName: "other.lan", Roots: pool, CurrentTime: t0}); err == nil {
		t.Error("server cert verifies for other.lan")
	}
	if !strings.HasPrefix(string(r.CAPEM), "-----BEGIN CERTIFICATE-----") || strings.Contains(string(r.CAPEM), "PRIVATE") {
		t.Fatalf("CAPEM is not the CA's public certificate alone: %.60q", r.CAPEM)
	}
	if len(strings.Split(r.CAFingerprint, ":")) != 32 {
		t.Fatalf("fingerprint %q: want 32 hex pairs (SHA-256)", r.CAFingerprint)
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{dir: 0o700, r.CAKeyFile: 0o600, r.KeyFile: 0o600, r.CAFile: 0o644, r.CertFile: 0o644} {
			if st, err := os.Stat(path); err != nil || st.Mode().Perm() != want {
				t.Errorf("%s: mode %v, want %v (err %v)", path, st.Mode().Perm(), want, err)
			}
		}
	}
}

func TestEnsureReuseAndReissue(t *testing.T) {
	dir := t.TempDir()
	first, err := Ensure(dir, hosts(t, "localhost", "game.lan"), t0)
	if err != nil {
		t.Fatal(err)
	}
	caDER := readCert(t, first.CAFile).Raw
	serial := func(r Result) string { return readCert(t, r.CertFile).SerialNumber.String() }
	s0 := serial(first)

	// The same hosts (a subset too), a month later: reused.
	r, err := Ensure(dir, hosts(t, "game.lan"), t0.AddDate(0, 1, 0))
	if err != nil || r.CA != "reused" || r.Server != "reused" || serial(r) != s0 {
		t.Fatalf("same hosts: CA %q server %q (err %v)", r.CA, r.Server, err)
	}
	// A new host: reissued from the same CA.
	r, err = Ensure(dir, hosts(t, "localhost", "game.lan", "10.0.0.7"), t0.AddDate(0, 1, 0))
	if err != nil || r.CA != "reused" || !strings.HasPrefix(r.Server, "reissued") || serial(r) == s0 {
		t.Fatalf("new host: CA %q server %q (err %v)", r.CA, r.Server, err)
	}
	if !strings.Contains(r.Server, "10.0.0.7") {
		t.Errorf("reissue reason %q doesn't name the new host", r.Server)
	}
	s1 := serial(r)
	issued := readCert(t, r.CertFile).NotAfter
	// 31 days before expiry: kept; 29 days: reissued.
	if r, err = Ensure(dir, hosts(t, "10.0.0.7"), issued.Add(-31*24*time.Hour)); err != nil || r.Server != "reused" {
		t.Fatalf("31 days left: server %q (err %v)", r.Server, err)
	}
	r, err = Ensure(dir, hosts(t, "10.0.0.7"), issued.Add(-29*24*time.Hour))
	if err != nil || !strings.HasPrefix(r.Server, "reissued") || serial(r) == s1 {
		t.Fatalf("29 days left: server %q (err %v)", r.Server, err)
	}
	if string(readCert(t, r.CAFile).Raw) != string(caDER) {
		t.Fatal("the CA changed: it must be made once and kept")
	}
	// Signed by the CA in the directory, still (a server cert from another CA is reissued).
	other := t.TempDir()
	o, _ := Ensure(other, hosts(t, "10.0.0.7"), t0)
	for _, f := range []string{"server.pem", "server-key.pem"} {
		b, _ := os.ReadFile(filepath.Join(other, f))
		_ = os.WriteFile(filepath.Join(dir, f), b, 0o600)
	}
	_ = o
	if r, err = Ensure(dir, hosts(t, "10.0.0.7"), t0); err != nil || !strings.HasPrefix(r.Server, "reissued") {
		t.Fatalf("a server cert from another CA: %q (err %v)", r.Server, err)
	}
}

func TestPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no POSIX modes")
	}
	dir := t.TempDir()
	r, err := Ensure(dir, hosts(t, "localhost"), t0)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{r.CAKeyFile, r.KeyFile} {
		if err := os.Chmod(key, 0o640); err != nil {
			t.Fatal(err)
		}
		_, err := Ensure(dir, hosts(t, "localhost"), t0)
		if err == nil || !strings.Contains(err.Error(), "chmod 600") {
			t.Errorf("%s group-readable: err %v, want a refusal naming chmod 600", filepath.Base(key), err)
		}
		if err := CheckKeyFile(key); err == nil {
			t.Errorf("CheckKeyFile(%s) at 0640: no error", filepath.Base(key))
		}
		_ = os.Chmod(key, 0o600)
	}
	// Half a CA (the key without its certificate) is never replaced by a new CA.
	_ = os.Remove(r.CAFile)
	if _, err := Ensure(dir, hosts(t, "localhost"), t0); err == nil {
		t.Error("ca-key.pem without ca.pem: no error")
	}
}

func TestLoadOwnPair(t *testing.T) {
	dir := t.TempDir()
	r, err := Ensure(dir, hosts(t, "localhost"), t0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := LoadPair(r.CertFile, r.KeyFile); err != nil {
		t.Fatalf("a good pair: %v", err)
	}
	if _, err := LoadPair(r.CertFile, r.CAKeyFile); err == nil || !strings.Contains(err.Error(), "match") {
		t.Errorf("mismatched key: err %v", err)
	}
	if _, err := LoadPair(filepath.Join(dir, "nope.pem"), r.KeyFile); err == nil {
		t.Error("missing cert: no error")
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(r.KeyFile, 0o644)
		if _, err := LoadPair(r.CertFile, r.KeyFile); err == nil || !strings.Contains(err.Error(), "chmod 600") {
			t.Errorf("world-readable key: err %v", err)
		}
	}
}

func TestDefaultHosts(t *testing.T) {
	got := DefaultHosts()
	joined := " " + strings.Join(got, " ") + " "
	for _, want := range []string{"localhost", "127.0.0.1", "::1"} {
		if !strings.Contains(joined, " "+want+" ") {
			t.Errorf("DefaultHosts %q lacks %s", got, want)
		}
	}
	if hn, err := os.Hostname(); err == nil && hn != "" && !strings.Contains(joined, " "+strings.ToLower(hn)+" ") {
		t.Errorf("DefaultHosts %q lacks the hostname %s", got, hn)
	}
	for _, h := range got {
		if ip := net.ParseIP(h); ip != nil && ip.IsLinkLocalUnicast() {
			t.Errorf("DefaultHosts has a link-local address %s", h)
		}
	}
	if _, err := ParseHosts(got); err != nil {
		t.Fatalf("DefaultHosts don't parse: %v", err)
	}
}

// The CA is never made over an existing one: half a pair, or a pair that
// doesn't match, refuses to start, and ca.pem stays as it was.
func TestCANeverReplaced(t *testing.T) {
	dir := t.TempDir()
	r, err := Ensure(dir, hosts(t, "localhost"), t0)
	if err != nil {
		t.Fatal(err)
	}
	ca0, _ := os.ReadFile(r.CAFile)
	other := t.TempDir()
	o, err := Ensure(other, hosts(t, "localhost"), t0)
	if err != nil {
		t.Fatal(err)
	}
	k, _ := os.ReadFile(o.CAKeyFile)
	key0, _ := os.ReadFile(r.CAKeyFile)
	if err := os.WriteFile(r.CAKeyFile, k, 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = Ensure(dir, hosts(t, "localhost"), t0)
	if err == nil || !strings.Contains(err.Error(), "do not match") || !strings.Contains(err.Error(), "ca.pem") {
		t.Fatalf("mismatched CA pair: err %v, want a refusal naming the pair", err)
	}
	if b, _ := os.ReadFile(r.CAFile); string(b) != string(ca0) {
		t.Fatal("ca.pem was rewritten")
	}
	_ = os.WriteFile(r.CAKeyFile, key0, 0o600)
	_ = os.Remove(r.CAKeyFile)
	if _, err := Ensure(dir, hosts(t, "localhost"), t0); err == nil || !strings.Contains(err.Error(), "only one is there") {
		t.Fatalf("ca.pem without its key: err %v", err)
	}
	if b, _ := os.ReadFile(r.CAFile); string(b) != string(ca0) {
		t.Fatal("ca.pem was rewritten")
	}
}

// A reissue keeps the previous certificate as server.pem.prev and says which
// hosts it added.
func TestReissueKeepsPrevAndNamesHosts(t *testing.T) {
	dir := t.TempDir()
	r, err := Ensure(dir, hosts(t, "localhost", "game.lan"), t0)
	if err != nil || r.Reissued || len(r.Added) != 0 {
		t.Fatalf("first: %+v %v", r, err)
	}
	old, _ := os.ReadFile(r.CertFile)
	r, err = Ensure(dir, hosts(t, "localhost", "game.lan", "10.0.0.7", "new.lan"), t0)
	if err != nil {
		t.Fatal(err)
	}
	if !r.Reissued || strings.Join(r.Added, ",") != "10.0.0.7,new.lan" || strings.Join(r.Hosts, ",") != "localhost,game.lan,10.0.0.7,new.lan" {
		t.Fatalf("reissue: Reissued %v Added %q Hosts %q", r.Reissued, r.Added, r.Hosts)
	}
	if prev, err := os.ReadFile(r.CertFile + ".prev"); err != nil || string(prev) != string(old) {
		t.Fatalf("server.pem.prev: %v (same as the old one: %v)", err, string(prev) == string(old))
	}
	if r.CA != "reused" {
		t.Fatalf("CA %q on a host change", r.CA)
	}
}

// A pair of your own covers what it covers: Missing lists the hosts it doesn't.
func TestMissingHosts(t *testing.T) {
	dir := t.TempDir()
	r, err := Ensure(dir, hosts(t, "localhost", "game.lan"), t0)
	if err != nil {
		t.Fatal(err)
	}
	pair, err := LoadPair(r.CertFile, r.KeyFile)
	if err != nil {
		t.Fatal(err)
	}
	if got := Missing(pair, hosts(t, "game.lan", "other.lan:8443", "10.0.0.9")); strings.Join(got, ",") != "other.lan,10.0.0.9" {
		t.Fatalf("Missing: %q", got)
	}
}
