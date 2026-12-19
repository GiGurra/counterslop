// Command counterslop serves the browser client and runs the game server.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/GiGurra/boa/pkg/boa"
	"github.com/gigurra/counterslop/internal/app"
	"github.com/gigurra/counterslop/internal/mcp"
	"github.com/gigurra/counterslop/internal/tlscert"
	"github.com/spf13/cobra"
)

// version is set at build time: go build -ldflags "-X main.version=<sha>".
var version = "dev"

// Params is the command line, declared for boa (cobra/pflag underneath): long flags
// take two dashes (--addr, --bots). There are no one-letter flags, so an old
// single-dash call (-addr) fails as an unknown shorthand instead of misparsing.
// A flag on the command line beats its env var.
type Params struct {
	Addr              string `descr:"listen address" default:":8080" env:"COUNTERSLOP_ADDR"`
	Friendlyfire      bool   `descr:"mp_friendlyfire: shots hit teammates" optional:"true" env:"COUNTERSLOP_FRIENDLYFIRE"`
	Dev               string `descr:"serve the client from this directory instead of the embedded copy (live edits)" optional:"true" env:"COUNTERSLOP_DEV"`
	Test              bool   `descr:"enable test-harness hooks (window.__cs, /debug/state, no speed checks); never in prod" optional:"true"`
	NetCodec          string `descr:"snapshot wire codec: delta (binary, the default) or json (the fallback; docs/replication.md)" default:"delta" env:"COUNTERSLOP_NET_CODEC"`
	Replays           bool   `descr:"record every round as a server replay under --replay-dir (off by default; tv_autorecord 0 pauses it; docs/replays.md)" optional:"true" env:"COUNTERSLOP_REPLAYS"`
	ReplayDir         string `descr:"where --replays records (one directory per match)" default:"replays" env:"COUNTERSLOP_REPLAY_DIR"`
	ReplayMaxMB       int    `descr:"the replays may take this many MB on disk; the oldest rounds are deleted beyond it" default:"2048" env:"COUNTERSLOP_REPLAY_MAX_MB"`
	MapsDir           string `descr:"load custom maps (<name>.json, docs/custom-maps.md) from this directory, again whenever its files change; a broken map is refused with the reason (logged)" optional:"true" env:"COUNTERSLOP_MAPS_DIR"`
	Bots              int    `descr:"target-practice bots to start with (admins can add/kick more)" optional:"true" env:"COUNTERSLOP_BOTS"`
	AdminPasswordFile string `descr:"file holding the admin password (else $COUNTERSLOP_ADMIN_PASSWORD; neither = everyone is admin)" optional:"true" env:"COUNTERSLOP_ADMIN_PASSWORD_FILE"`
	// The password itself only comes from the environment (never a flag: it would show in ps).
	AdminPasswordEnv string `descr:"admin password" boa:"noflag" env:"COUNTERSLOP_ADMIN_PASSWORD" optional:"true"`
	// The server MCP (docs/mcp.md): off unless --mcp-addr is given. Its secrets
	// come only from the environment, like the admin password.
	MCPAddr         string `descr:"serve the admin MCP here (a port alone binds 127.0.0.1; name a host to expose it, which needs auth); empty = no MCP" optional:"true" env:"COUNTERSLOP_MCP_ADDR"`
	MCPDebug        bool   `descr:"add the MCP's debugger tools (pause/step, set any state, puppets) without --test; never in prod" optional:"true" env:"COUNTERSLOP_MCP_DEBUG"`
	MCPClientID     string `descr:"OAuth client id for the MCP's client-credentials token endpoint (secret: $COUNTERSLOP_MCP_CLIENT_SECRET)" optional:"true" env:"COUNTERSLOP_MCP_CLIENT_ID"`
	MCPToken        string `descr:"MCP bearer token" boa:"noflag" env:"COUNTERSLOP_MCP_TOKEN" optional:"true"`
	MCPPathSecret   string `descr:"MCP secret path segment (/mcp/<secret>)" boa:"noflag" env:"COUNTERSLOP_MCP_PATH_SECRET" optional:"true"`
	MCPClientSecret string `descr:"MCP OAuth client secret" boa:"noflag" env:"COUNTERSLOP_MCP_CLIENT_SECRET" optional:"true"`
	// HTTPS without a proxy (README "HTTPS without a proxy"): off unless --tls.
	TLS     bool     `descr:"serve HTTPS on --addr instead of http: with a local CA and a server certificate made in --tls-dir on first use (install its ca.pem in your browsers and phones, also served at /ca.pem), or your own --tls-cert/--tls-key" optional:"true" env:"COUNTERSLOP_TLS"`
	TLSHost []string `descr:"a name or IP the certificate is for, host or host:port (the port only goes into the URLs printed at start), repeatable; default: localhost, 127.0.0.1, ::1, this machine's hostname and its network addresses" optional:"true" env:"COUNTERSLOP_TLS_HOSTS"`
	TLSDir  string   `descr:"where --tls keeps the local CA and the server certificate (default: <user config dir>/counterslop/certs, ~/.config/counterslop/certs on Linux)" optional:"true" env:"COUNTERSLOP_TLS_DIR"`
	TLSCert string   `descr:"with --tls: your own certificate file (PEM, the full chain) instead of the generated one; needs --tls-key" optional:"true" env:"COUNTERSLOP_TLS_CERT"`
	TLSKey  string   `descr:"with --tls: the key of --tls-cert (PEM; mode 600)" optional:"true" env:"COUNTERSLOP_TLS_KEY"`
}

// tlsServing is what --tls serves with: the TLS config, the local CA's public
// certificate for /ca.pem (nil with --tls-cert), the URLs to open, and what to log.
type tlsServing struct {
	Config *tls.Config
	CAPEM  []byte
	URLs   []string
	Log    []any    // slog attributes: what was made or reused, the CA's path and fingerprint; never a key
	Notice string   // a reissued server certificate, said plainly
	Warn   []string // e.g. a certificate of your own that doesn't cover a --tls-host
}

// tlsHosts: --tls-host (COUNTERSLOP_TLS_HOSTS as CSV), or the defaults.
func tlsHosts(p Params) ([]tlscert.Host, error) {
	if len(p.TLSHost) == 0 {
		return tlscert.ParseHosts(tlscert.DefaultHosts())
	}
	return tlscert.ParseHosts(p.TLSHost)
}

// tlsSetup checks the --tls flags and makes, reuses or loads the certificates
// (nil without --tls).
func tlsSetup(p Params, now time.Time) (*tlsServing, error) {
	if !p.TLS {
		for _, f := range []struct{ name, set string }{{"--tls-host", strings.Join(p.TLSHost, ",")}, {"--tls-dir", p.TLSDir}, {"--tls-cert", p.TLSCert}, {"--tls-key", p.TLSKey}} {
			if f.set != "" {
				return nil, fmt.Errorf("%s needs --tls (or COUNTERSLOP_TLS=true)", f.name)
			}
		}
		return nil, nil
	}
	if (p.TLSCert == "") != (p.TLSKey == "") {
		return nil, errors.New("give both --tls-cert and --tls-key, or neither (then --tls makes its own)")
	}
	hosts, err := tlsHosts(p)
	if err != nil {
		return nil, fmt.Errorf("--tls-host: %w", err)
	}
	if p.TLSCert != "" {
		if p.TLSDir != "" {
			return nil, errors.New("--tls-dir is where --tls keeps the certificates it makes: with --tls-cert/--tls-key it has nothing to do")
		}
		pair, err := tlscert.LoadPair(p.TLSCert, p.TLSKey)
		if err != nil {
			return nil, err
		}
		urls := tlscert.URLs(hosts, p.Addr)
		var warn []string
		if len(p.TLSHost) > 0 { // never modified: a host it lacks is the owner's to fix
			if miss := tlscert.Missing(pair, hosts); len(miss) > 0 {
				warn = append(warn, fmt.Sprintf("%s doesn't cover %s: browsers will refuse it there (starting anyway; --tls-cert is never modified)", p.TLSCert, strings.Join(miss, ", ")))
			}
		}
		if len(p.TLSHost) == 0 { // the certificate's own names, not this machine's
			if leaf, err := x509.ParseCertificate(pair.Certificate[0]); err == nil {
				var own []string
				own = append(own, leaf.DNSNames...)
				for _, ip := range leaf.IPAddresses {
					own = append(own, ip.String())
				}
				if hs, err := tlscert.ParseHosts(own); err == nil {
					urls = tlscert.URLs(hs, p.Addr)
				}
			}
		}
		return &tlsServing{Config: &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}, URLs: urls,
			Log: []any{"cert", p.TLSCert}, Warn: warn}, nil
	}
	dir := p.TLSDir
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return nil, fmt.Errorf("no --tls-dir and no user config directory: %w", err)
		}
		dir = filepath.Join(base, "counterslop", "certs")
	}
	r, err := tlscert.Ensure(dir, hosts, now)
	if err != nil {
		return nil, err
	}
	pair, err := tlscert.LoadPair(r.CertFile, r.KeyFile)
	if err != nil {
		return nil, err
	}
	notice := ""
	if r.Reissued {
		added := ""
		if len(r.Added) > 0 {
			added = " (added " + strings.Join(r.Added, ", ") + ")"
		}
		notice = fmt.Sprintf("server certificate reissued for hosts %s%s; the CA is unchanged, no need to re-trust", strings.Join(r.Hosts, ", "), added)
	}
	return &tlsServing{Config: &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}, CAPEM: r.CAPEM, URLs: tlscert.URLs(hosts, p.Addr),
		Log: []any{"ca", r.CA, "ca_file", r.CAFile, "ca_sha256", r.CAFingerprint, "cert", r.Server, "hosts", r.Hosts}, Notice: notice}, nil
}

// mcpAuth is the MCP's auth from the params, checked for its listen address
// (nil: no MCP).
func mcpAuth(p Params) (*mcp.Auth, string, error) {
	if p.MCPAddr == "" {
		return nil, "", nil
	}
	a := &mcp.Auth{Token: p.MCPToken, PathSecret: p.MCPPathSecret, ClientID: p.MCPClientID, ClientSecret: p.MCPClientSecret}
	addr := mcp.ListenAddr(p.MCPAddr)
	if err := a.Check(addr); err != nil {
		return nil, "", err
	}
	return a, addr, nil
}

// parseParams parses the command line (env vars from the process environment).
// ran is false when it only printed help.
func parseParams(args []string) (p Params, ran bool, err error) {
	err = boa.CmdT[Params]{
		Use:         "counterslop",
		Short:       "counterslop: the browser parody shooter's game server and client",
		Args:        cobra.NoArgs,
		SubCmds:     []*cobra.Command{mapCmd(os.Stdout)},
		ParamEnrich: boa.ParamEnricherCombine(boa.ParamEnricherName, boa.ParamEnricherBool), // no auto one-letter flags
		RunFunc:     func(params *Params, _ *cobra.Command, _ []string) { p, ran = *params, true },
	}.RunArgsE(args)
	return p, ran, err
}

// usageError explains a bad command line; an old single-dash long flag gets a hint.
func usageError(err error) string {
	msg := fmt.Sprintf("counterslop: %v (see --help)", err)
	if strings.Contains(err.Error(), "shorthand") {
		msg += "\nlong flags take two dashes: --addr, --bots, --dev, ..."
	}
	return msg
}

// adminPassword: the file flag wins, then $COUNTERSLOP_ADMIN_PASSWORD; "" = everyone is admin.
func adminPassword(p Params) (string, error) {
	if p.AdminPasswordFile == "" {
		return p.AdminPasswordEnv, nil
	}
	b, err := os.ReadFile(p.AdminPasswordFile)
	if err != nil {
		return "", fmt.Errorf("reading admin password file: %w", err)
	}
	return strings.TrimSpace(string(b)), nil
}

func main() {
	p, ran, err := parseParams(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, usageError(err))
		os.Exit(2)
	}
	if !ran {
		return // --help
	}
	adminPw, err := adminPassword(p)
	if err != nil {
		slog.Error("starting", "err", err)
		os.Exit(1)
	}
	mauth, maddr, err := mcpAuth(p)
	if err != nil {
		slog.Error("starting the MCP", "err", err)
		os.Exit(1)
	}
	tlsOn, err := tlsSetup(p, time.Now())
	if err != nil {
		slog.Error("starting HTTPS (--tls)", "err", err)
		os.Exit(1)
	}
	var caPEM []byte
	if tlsOn != nil {
		caPEM = tlsOn.CAPEM
	}
	a, err := app.New(app.Options{CAPEM: caPEM, MCP: mauth, MCPDebug: p.MCPDebug, Version: version, Dev: p.Dev, Test: p.Test, Bots: p.Bots, AdminPassword: adminPw, FriendlyFire: p.Friendlyfire, NetCodec: p.NetCodec, ReplayDir: p.replayDir(), ReplayMaxMB: p.ReplayMaxMB, MapsDir: p.MapsDir})
	if err != nil {
		slog.Error("starting", "err", err)
		os.Exit(1)
	}
	go a.Server.Run(make(chan struct{}))
	if p.MapsDir != "" {
		go a.WatchMaps(time.NewTicker(2 * time.Second).C) // hot reload: a mapper saves, the map is back in 2 s
	}
	if a.MCP != nil {
		ways := []string{}
		for name, on := range map[string]bool{"token": mauth.Token != "", "path secret": mauth.PathSecret != "", "oauth client credentials": mauth.ClientID != ""} {
			if on {
				ways = append(ways, name)
			}
		}
		slices.Sort(ways)
		slog.Info("admin MCP listening", "addr", maddr, "loopback", mcp.Loopback(maddr), "auth", ways, "debug", p.MCPDebug || p.Test) // never the secrets
		go func() {
			if err := http.ListenAndServe(maddr, a.MCP); err != nil {
				slog.Error("MCP stopped", "err", err)
				os.Exit(1)
			}
		}()
	}

	slog.Info("counterslop listening", "addr", p.Addr, "version", version, "build", a.Build, "map", a.Server.Map.Name, "test", p.Test, "codec", p.NetCodec, "tls", tlsOn != nil, "replays", a.Server.ReplayDir(), "admin", map[bool]string{true: "open (no password: everyone is admin)", false: "password"}[adminPw == ""])
	if tlsOn != nil {
		slog.Info("serving HTTPS", tlsOn.Log...)
		if tlsOn.Notice != "" {
			slog.Info(tlsOn.Notice)
		}
		for _, w := range tlsOn.Warn {
			slog.Warn(w)
		}
		for _, u := range tlsOn.URLs {
			slog.Info("open", "url", u)
		}
		if tlsOn.CAPEM != nil {
			slog.Info("trust the local CA once on each device: its ca.pem is above, and at /ca.pem on the server (README: HTTPS without a proxy)")
		}
		hs := &http.Server{Addr: p.Addr, Handler: a.Handler, TLSConfig: tlsOn.Config}
		if err := hs.ListenAndServeTLS("", ""); err != nil {
			slog.Error("server stopped", "err", err)
			os.Exit(1)
		}
		return
	}
	if err := http.ListenAndServe(p.Addr, a.Handler); err != nil {
		slog.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

// replayDir is where the server records replays ("" = off): only with
// --replays, which is opt in.
func (p Params) replayDir() string {
	if !p.Replays {
		return ""
	}
	return p.ReplayDir
}
