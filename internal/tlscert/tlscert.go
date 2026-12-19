// Package tlscert makes the certificates for counterslop --tls (the mkcert
// pattern, with Go's crypto only): a local CA made once, and a server
// certificate signed by it for the hosts the server is reached by. Users trust
// the CA once (ca.pem, also served at /ca.pem); the server certificate is
// reissued from the same CA when the hosts change or it nears its end.
//
//	<dir>/ca.pem          the CA's certificate (public: install it in browsers and phones)
//	<dir>/ca-key.pem      the CA's key (0600; never leaves the machine)
//	<dir>/server.pem      the server's certificate (ECDSA P-256, 397 days)
//	<dir>/server-key.pem  its key (0600)
package tlscert

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io/fs"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	CAValidity     = 10 * 365 * 24 * time.Hour
	ServerValidity = 397 * 24 * time.Hour // the most browsers (Apple's) accept for a server certificate is 398 days
	RenewBefore    = 30 * 24 * time.Hour  // a server certificate with less left is reissued at start
)

// Host is one name or IP the certificate is for. Port only shapes the URLs
// printed at start (a certificate can't name a port).
type Host struct {
	Name string // a DNS name, lower case; "" for an IP
	IP   net.IP
	Port string
}

// String is the host as a certificate names it (no port).
func (h Host) String() string {
	if h.IP != nil {
		return h.IP.String()
	}
	return h.Name
}

// ParseHost reads "name", "name:port", "1.2.3.4", "1.2.3.4:port", "::1",
// "[::1]" or "[::1]:port".
func ParseHost(s string) (Host, error) {
	s = strings.TrimSpace(s)
	in := s
	port := ""
	switch {
	case s == "":
		return Host{}, errors.New("an empty host")
	case strings.HasPrefix(s, "["):
		if strings.HasSuffix(s, "]") {
			s = s[1 : len(s)-1]
		} else {
			h, p, err := net.SplitHostPort(s)
			if err != nil {
				return Host{}, fmt.Errorf("host %q: %v", in, err)
			}
			s, port = h, p
		}
	case net.ParseIP(s) != nil: // a bare IP, IPv6 with its colons too
	case strings.Contains(s, ":"):
		h, p, err := net.SplitHostPort(s)
		if err != nil {
			return Host{}, fmt.Errorf("host %q: %v", in, err)
		}
		s, port = h, p
	}
	if port != "" || strings.HasSuffix(in, ":") {
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return Host{}, fmt.Errorf("host %q: the port must be a number 1-65535", in)
		}
	}
	if ip := net.ParseIP(s); ip != nil {
		return Host{IP: ip, Port: port}, nil
	}
	if strings.HasPrefix(in, "[") {
		return Host{}, fmt.Errorf("host %q: not an IPv6 address", in)
	}
	name := strings.TrimSuffix(strings.ToLower(s), ".")
	if name == "" {
		return Host{}, fmt.Errorf("host %q: no name", in)
	}
	for _, label := range strings.Split(name, ".") {
		if label == "" {
			return Host{}, fmt.Errorf("host %q: an empty label", in)
		}
		for i, r := range label {
			ok := r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' && i > 0 || r == '*' && label == "*"
			if !ok {
				return Host{}, fmt.Errorf("host %q: a name has letters, digits, '-' and '.' only (no scheme, path or port name)", in)
			}
		}
	}
	return Host{Name: name, Port: port}, nil
}

// ParseHosts parses each entry, splitting comma-separated ones (the env var's
// CSV), dropping repeats of a host (the first one's port wins).
func ParseHosts(in []string) ([]Host, error) {
	var out []Host
	seen := map[string]bool{}
	for _, entry := range in {
		for _, s := range strings.Split(entry, ",") {
			if strings.TrimSpace(s) == "" {
				continue
			}
			h, err := ParseHost(s)
			if err != nil {
				return nil, err
			}
			if !seen[h.String()] {
				seen[h.String()] = true
				out = append(out, h)
			}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("no hosts")
	}
	return out, nil
}

// DefaultHosts is what the certificate covers when none are given: localhost,
// its loopback addresses, the machine's hostname and its interface addresses
// (link-local ones left out: no browser URL uses them).
func DefaultHosts() []string {
	out := []string{"localhost", "127.0.0.1", "::1"}
	if hn, err := os.Hostname(); err == nil {
		if h, err := ParseHost(hn); err == nil && h.Name != "" {
			out = append(out, h.Name)
		}
	}
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		n, ok := a.(*net.IPNet)
		if !ok || n.IP.IsLoopback() || n.IP.IsLinkLocalUnicast() || n.IP.IsLinkLocalMulticast() || n.IP.IsUnspecified() {
			continue
		}
		if s := n.IP.String(); !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// URLs are the addresses to open: each host on its own port if it named one,
// else on the listen address's port (left out at 443).
func URLs(hosts []Host, addr string) []string {
	_, listen, err := net.SplitHostPort(addr)
	if err != nil {
		listen = ""
	}
	out := make([]string, 0, len(hosts))
	for _, h := range hosts {
		port := h.Port
		if port == "" {
			port = listen
		}
		host := h.String()
		if h.IP != nil && h.IP.To4() == nil {
			host = "[" + host + "]"
		}
		if port != "" && port != "443" {
			host += ":" + port
		}
		out = append(out, "https://"+host+"/")
	}
	return out
}

// Result is what Ensure found or made. CA and Server say what happened:
// "made", "reused", or "reissued: <why>".
type Result struct {
	CAFile, CAKeyFile, CertFile, KeyFile string
	CA, Server                           string
	CAFingerprint                        string // SHA-256 of the CA certificate, hex pairs
	CAPEM                                []byte // the CA certificate alone (public)
	// Reissued: a server certificate that was there was replaced (the old one
	// kept as server.pem.prev). Hosts is what the certificate covers now, Added
	// the hosts the old one lacked.
	Reissued bool
	Hosts    []string
	Added    []string
}

// Ensure makes or reuses the CA and the server certificate in dir for hosts.
// The CA is made once and never replaced; the server certificate is reissued
// from it when it doesn't cover every host, has RenewBefore or less left, or
// wasn't signed by it. Key files others can read are refused, not used.
func Ensure(dir string, hosts []Host, now time.Time) (Result, error) {
	r := Result{
		CAFile: filepath.Join(dir, "ca.pem"), CAKeyFile: filepath.Join(dir, "ca-key.pem"),
		CertFile: filepath.Join(dir, "server.pem"), KeyFile: filepath.Join(dir, "server-key.pem"),
	}
	if len(hosts) == 0 {
		return r, errors.New("no hosts for the certificate")
	}
	if err := ensureDir(dir); err != nil {
		return r, err
	}
	ca, caKey, how, err := ensureCA(r.CAFile, r.CAKeyFile, now)
	if err != nil {
		return r, err
	}
	r.CA = how
	r.CAPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ca.Raw})
	r.CAFingerprint = Fingerprint(ca)
	for _, h := range hosts {
		r.Hosts = append(r.Hosts, h.String())
	}
	why, added, err := serverReuse(r.CertFile, r.KeyFile, ca, hosts, now)
	if err != nil {
		return r, err
	}
	if why == "" {
		r.Server = "reused"
		return r, nil
	}
	if exists(r.CertFile) { // the one being replaced, kept for a look (or to go back by hand)
		old, err := os.ReadFile(r.CertFile)
		if err != nil {
			return r, err
		}
		if err := writeFile(r.CertFile+".prev", old, 0o644); err != nil {
			return r, err
		}
		r.Reissued, r.Added = true, added
	}
	if err := issueServer(r.CertFile, r.KeyFile, ca, caKey, hosts, now); err != nil {
		return r, err
	}
	r.Server = why
	return r, nil
}

// Fingerprint is a certificate's SHA-256 as colon-separated hex pairs (what
// browsers and Keychain show).
func Fingerprint(c *x509.Certificate) string {
	sum := sha256.Sum256(c.Raw)
	parts := make([]string, len(sum))
	for i, b := range sum {
		parts[i] = fmt.Sprintf("%02X", b)
	}
	return strings.Join(parts, ":")
}

// CheckKeyFile refuses a private key file the group or others can read.
func CheckKeyFile(path string) error {
	st, err := os.Stat(path)
	if err != nil {
		return err
	}
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s is readable by others (mode %04o): chmod 600 %s", path, st.Mode().Perm(), path)
	}
	return nil
}

// LoadPair loads a certificate and key of your own (--tls-cert/--tls-key):
// both must exist, match, and the key must be private to its owner.
func LoadPair(certFile, keyFile string) (tls.Certificate, error) {
	if err := CheckKeyFile(keyFile); err != nil {
		return tls.Certificate{}, err
	}
	c, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		if strings.Contains(err.Error(), "does not match") {
			return c, fmt.Errorf("%s and %s: the key does not match the certificate", certFile, keyFile)
		}
		return c, err
	}
	return c, nil
}

// ensureDir makes the directory 0700. One that is already there is used as it
// is: the keys in it are 0600 on their own (and refused when they aren't).
func ensureDir(dir string) error {
	st, err := os.Stat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return os.MkdirAll(dir, 0o700)
	}
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	return nil
}

func exists(path string) bool { _, err := os.Stat(path); return err == nil }

func ensureCA(certFile, keyFile string, now time.Time) (*x509.Certificate, crypto.Signer, string, error) {
	hasCert, hasKey := exists(certFile), exists(keyFile)
	if hasCert != hasKey {
		return nil, nil, "", fmt.Errorf("%s and %s come as a pair, and only one is there: restore the other (a new CA would undo every device that trusts the old one), or delete both to start over", certFile, keyFile)
	}
	if hasCert {
		if err := CheckKeyFile(keyFile); err != nil {
			return nil, nil, "", err
		}
		ca, key, err := loadCertKey(certFile, keyFile)
		if err != nil {
			if strings.Contains(err.Error(), "does not match") {
				return nil, nil, "", fmt.Errorf("the local CA's %s and %s do not match: restore the right ca-key.pem (a new CA would undo every device that trusts this one), or delete both to start over", certFile, keyFile)
			}
			return nil, nil, "", fmt.Errorf("the local CA: %w", err)
		}
		if !ca.IsCA {
			return nil, nil, "", fmt.Errorf("%s is not a CA certificate", certFile)
		}
		if now.After(ca.NotAfter) {
			return nil, nil, "", fmt.Errorf("the local CA in %s expired on %s: delete ca.pem and ca-key.pem to make a new one (and install it again)", certFile, ca.NotAfter.Format(time.DateOnly))
		}
		return ca, key, "reused", nil
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, "", err
	}
	host, _ := os.Hostname()
	tpl := &x509.Certificate{
		SerialNumber:          serial(),
		Subject:               pkix.Name{Organization: []string{"counterslop local CA"}, CommonName: strings.TrimSpace("counterslop local CA " + host)},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(CAValidity),
		IsCA:                  true,
		BasicConstraintsValid: true,
		MaxPathLenZero:        true,
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign | x509.KeyUsageDigitalSignature,
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, "", err
	}
	if err := writePair(certFile, keyFile, der, key); err != nil {
		return nil, nil, "", err
	}
	ca, err := x509.ParseCertificate(der)
	return ca, key, "made", err
}

// serverReuse says why the server certificate must be issued ("" = reuse it).
func serverReuse(certFile, keyFile string, ca *x509.Certificate, hosts []Host, now time.Time) (why string, added []string, err error) {
	hasCert, hasKey := exists(certFile), exists(keyFile)
	if !hasCert && !hasKey {
		return "made", nil, nil
	}
	if hasKey {
		if err := CheckKeyFile(keyFile); err != nil {
			return "", nil, err
		}
	}
	if !hasCert || !hasKey {
		return "reissued: half a pair", nil, nil
	}
	c, _, err := loadCertKey(certFile, keyFile)
	if err != nil {
		return "reissued: " + err.Error(), nil, nil
	}
	added = missingHosts(c, hosts)
	pool := x509.NewCertPool()
	pool.AddCert(ca)
	if _, err := c.Verify(x509.VerifyOptions{Roots: pool, CurrentTime: now}); err != nil {
		return "reissued: not valid under the local CA (" + err.Error() + ")", added, nil
	}
	if left := c.NotAfter.Sub(now); left <= RenewBefore {
		return fmt.Sprintf("reissued: %d days left", int(left.Hours()/24)), added, nil
	}
	if len(added) > 0 {
		return "reissued: new hosts " + strings.Join(added, ", "), added, nil
	}
	return "", nil, nil
}

func missingHosts(c *x509.Certificate, hosts []Host) []string {
	var out []string
	for _, h := range hosts {
		if c.VerifyHostname(h.String()) != nil {
			out = append(out, h.String())
		}
	}
	return out
}

// Missing lists the hosts a certificate of your own (--tls-cert) doesn't cover.
func Missing(pair tls.Certificate, hosts []Host) []string {
	c := pair.Leaf
	if c == nil {
		var err error
		if c, err = x509.ParseCertificate(pair.Certificate[0]); err != nil {
			return []string{"(unreadable certificate)"}
		}
	}
	return missingHosts(c, hosts)
}

func issueServer(certFile, keyFile string, ca *x509.Certificate, caKey crypto.Signer, hosts []Host, now time.Time) error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	tpl := &x509.Certificate{
		SerialNumber: serial(),
		Subject:      pkix.Name{Organization: []string{"counterslop"}, CommonName: hosts[0].String()},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(ServerValidity - time.Hour), // 397 days from NotBefore at most
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	for _, h := range hosts {
		if h.IP != nil {
			tpl.IPAddresses = append(tpl.IPAddresses, h.IP)
		} else {
			tpl.DNSNames = append(tpl.DNSNames, h.Name)
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, ca, &key.PublicKey, caKey)
	if err != nil {
		return err
	}
	return writePair(certFile, keyFile, der, key)
}

func serial() *big.Int {
	n, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		panic(err) // crypto/rand doesn't fail
	}
	return n
}

func loadCertKey(certFile, keyFile string) (*x509.Certificate, crypto.Signer, error) {
	pair, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, nil, err
	}
	c, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return nil, nil, err
	}
	key, ok := pair.PrivateKey.(crypto.Signer)
	if !ok {
		return nil, nil, fmt.Errorf("%s: not a signing key", keyFile)
	}
	return c, key, nil
}

// writePair writes the certificate (0644) and its key (0600), each through a
// temporary file renamed into place, so a crash never leaves half a file.
func writePair(certFile, keyFile string, der []byte, key *ecdsa.PrivateKey) error {
	kb, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	if err := writeFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: kb}), 0o600); err != nil {
		return err
	}
	return writeFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644)
}

func writeFile(path string, b []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // gone after the rename; cleans up on an error
	if err := f.Chmod(mode); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
