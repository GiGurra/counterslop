package main

import (
	"crypto/tls"
	"crypto/x509"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gigurra/counterslop/internal/app"
	"github.com/gorilla/websocket"
)

// --tls and its flags, and COUNTERSLOP_TLS_HOSTS as CSV.
func TestParamsTLS(t *testing.T) {
	clearEnv(t)
	p := mustParse(t, "--tls", "--tls-host", "game.lan", "--tls-host", "10.0.0.2:8443", "--tls-dir", "/c", "--tls-cert", "/a.pem", "--tls-key", "/a-key.pem")
	if !p.TLS || !reflect.DeepEqual(p.TLSHost, []string{"game.lan", "10.0.0.2:8443"}) || p.TLSDir != "/c" || p.TLSCert != "/a.pem" || p.TLSKey != "/a-key.pem" {
		t.Fatalf("flags: %+v", p)
	}
	if p := mustParse(t); p.TLS || p.TLSHost != nil || p.TLSDir != "" {
		t.Fatalf("default: plain http, got %+v", p)
	}
	t.Setenv("COUNTERSLOP_TLS", "true")
	t.Setenv("COUNTERSLOP_TLS_HOSTS", "game.lan,[::1]:8443,10.0.0.2")
	t.Setenv("COUNTERSLOP_TLS_DIR", "/e")
	p = mustParse(t)
	hs, err := tlsHosts(p)
	if err != nil || !p.TLS || p.TLSDir != "/e" || len(hs) != 3 || hs[1].Port != "8443" || hs[2].String() != "10.0.0.2" {
		t.Fatalf("env: %+v hosts %+v err %v", p, hs, err)
	}
}

// What --tls refuses before serving anything.
func TestTLSSetupRefuses(t *testing.T) {
	clearEnv(t)
	dir := t.TempDir()
	cert, key := filepath.Join(dir, "c.pem"), filepath.Join(dir, "k.pem")
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"--tls-host", "game.lan"}, "--tls-host needs --tls"},
		{[]string{"--tls-cert", cert, "--tls-key", key}, "--tls-cert needs --tls"},
		{[]string{"--tls", "--tls-cert", cert}, "both --tls-cert and --tls-key"},
		{[]string{"--tls", "--tls-key", key}, "both --tls-cert and --tls-key"},
		{[]string{"--tls", "--tls-cert", cert, "--tls-key", key, "--tls-dir", dir}, "--tls-dir"},
		{[]string{"--tls", "--tls-cert", cert, "--tls-key", key}, "no such file"}, // not there
		{[]string{"--tls", "--tls-host", "https://game.lan", "--tls-dir", dir}, "https://game.lan"},
	} {
		_, err := tlsSetup(mustParse(t, c.args...), time.Now())
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: err %v, want one naming %q", c.args, err, c.want)
		}
	}
	if s, err := tlsSetup(mustParse(t), time.Now()); err != nil || s != nil {
		t.Fatalf("no --tls: %v %v", s, err)
	}
}

// --tls end to end, in process: a client that trusts only the generated CA gets
// the page and /ca.pem, and opens the game socket over wss (its origin check as
// a browser on that address sends it).
func TestTLSEndToEnd(t *testing.T) {
	clearEnv(t)
	dir := filepath.Join(t.TempDir(), "certs")
	s, err := tlsSetup(mustParse(t, "--tls", "--tls-dir", dir, "--tls-host", "127.0.0.1", "--addr", "127.0.0.1:8443"), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(s.URLs, []string{"https://127.0.0.1:8443/"}) {
		t.Fatalf("URLs %q", s.URLs)
	}
	if _, err := os.Stat(filepath.Join(dir, "ca.pem")); err != nil {
		t.Fatal(err)
	}
	a, err := app.New(app.Options{Version: "tls-test", CAPEM: s.CAPEM})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewUnstartedServer(a.Handler)
	ts.TLS = s.Config
	ts.StartTLS()
	defer ts.Close()

	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(s.CAPEM) {
		t.Fatal("CAPEM: no certificate")
	}
	trust := &tls.Config{RootCAs: roots}
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: trust}, Timeout: 30 * time.Second} // wall: a hang guard only
	get := func(path string) (*http.Response, string) {
		t.Helper()
		res, err := client.Get(ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res, string(b)
	}
	if res, body := get("/"); res.StatusCode != 200 || !strings.Contains(body, "<html") {
		t.Fatalf("GET /: %d %.80q", res.StatusCode, body)
	}
	res, body := get("/ca.pem")
	if res.StatusCode != 200 || body != string(s.CAPEM) || res.Header.Get("Content-Type") != "application/x-x509-ca-cert" {
		t.Fatalf("GET /ca.pem: %d %q %.40q", res.StatusCode, res.Header.Get("Content-Type"), body)
	}
	// Not trusting the CA: refused (the certificate really is the generated one).
	if _, err := (&http.Client{Timeout: 30 * time.Second}).Get(ts.URL + "/"); err == nil { // wall: a hang guard only
		t.Fatal("a client without the CA connected")
	}

	u, _ := url.Parse(ts.URL)
	d := websocket.Dialer{TLSClientConfig: trust, HandshakeTimeout: 30 * time.Second} // wall: a hang guard only
	conn, resp, err := d.Dial("wss://"+u.Host+"/ws", http.Header{"Origin": {ts.URL}})
	if err != nil {
		t.Fatalf("wss /ws: %v (%v)", err, resp)
	}
	conn.Close()
}

// Without --tls (or with a certificate of your own) there is no /ca.pem.
func TestNoCAPEMWithoutTLS(t *testing.T) {
	a, err := app.New(app.Options{Version: "plain"})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	a.Handler.ServeHTTP(rec, httptest.NewRequest("GET", "/ca.pem", nil))
	if rec.Code == 200 && strings.Contains(rec.Body.String(), "CERTIFICATE") {
		t.Fatalf("/ca.pem served without --tls: %d", rec.Code)
	}
}
