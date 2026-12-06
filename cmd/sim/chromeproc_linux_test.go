package main

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestChromeDiesWithTheHarness (tk_680ac905): a harness SIGKILLed with a
// browser open (a go test timeout, a CI cancel) left Chrome and its 9 children
// orphaned under init for days, and its user-data-dir in /tmp. A child process
// launches a browser the harness's way and is SIGKILLed: no process may keep
// using that user-data-dir, and the next launch's sweep removes the dir.
func TestChromeDiesWithTheHarness(t *testing.T) {
	if os.Getenv("CS_SIM_CHROME_CHILD") == "1" {
		b, err := launchBrowser(320, 200, true, gpuFlags("swiftshader", false)...)
		if err != nil {
			fmt.Println("ERR", err)
			os.Exit(1)
		}
		if _, err := b.newPage("about:blank", 320, 200); err != nil { // a renderer too
			fmt.Println("ERR", err)
			os.Exit(1)
		}
		fmt.Println("DIR", b.dataDir)
		select {} // until SIGKILLed
	}
	if _, err := findChrome(); err != nil {
		t.Skip("no Chrome:", err)
	}
	// Not t.TempDir(): Chrome's sockets under TMPDIR need a short path.
	tmp, err := os.MkdirTemp("", "cs")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tmp)
	child := exec.Command(os.Args[0], "-test.run=^TestChromeDiesWithTheHarness$")
	child.Env = append(os.Environ(), "CS_SIM_CHROME_CHILD=1", "TMPDIR="+tmp)
	out, err := child.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(out).ReadString('\n')
	dir, ok := strings.CutPrefix(strings.TrimSpace(line), "DIR ")
	if err != nil || !ok {
		_ = child.Process.Kill()
		t.Fatalf("child: %q %v", line, err)
	}
	if len(chromeDirUsers(dir)) == 0 {
		t.Fatalf("no process uses %s while the browser runs", dir)
	}
	_ = child.Process.Signal(syscall.SIGKILL)
	_ = child.Wait()

	var users []int
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) { // wall: hang guard (Chrome's processes exiting)
		if users = chromeDirUsers(dir); len(users) == 0 {
			break
		}
	}
	if len(users) > 0 {
		var kinds []string
		for _, pid := range users { // don't leave them behind for the next run
			kinds = append(kinds, chromeKind(pid))
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		t.Fatalf("%d Chrome process(es) outlived the SIGKILLed harness: %v %v", len(users), users, kinds)
	}
	gone := false
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) { // wall: hang guard (the watchdog removing the dir)
		if _, err := os.Stat(dir); os.IsNotExist(err) {
			gone = true
			break
		}
	}
	if !gone {
		t.Errorf("%s still there after the harness died", dir)
	}
}

// TestSweepChromeDirs: a launch removes the user-data-dirs no harness holds (a
// harness and its watchdog both killed, or a dir from before the lock), and
// keeps a live harness's, one made a moment ago, and an old-style one (no lock
// file) a process still uses: another checkout's cmd/sim from before the lock.
func TestSweepChromeDirs(t *testing.T) {
	tmp := t.TempDir()
	mk := func(name string) string {
		d := tmp + "/cs-sim-chrome-" + name
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
		return d
	}
	live, dead, old, fresh, used := mk("live"), mk("dead"), mk("old"), mk("fresh"), mk("used")
	// A process "using" used: its command line names it as --user-data-dir.
	user := exec.Command("sh", "-c", "sleep 60; :", "sh", "--user-data-dir="+used)
	if err := user.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = user.Process.Kill(); _ = user.Wait() }()
	f, err := lockChromeDir(live)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	g, err := lockChromeDir(dead)
	if err != nil {
		t.Fatal(err)
	}
	g.Close() // its harness is gone
	long := time.Unix(0, 0)
	for _, d := range []string{old, used} {
		if err := os.Chtimes(d, long, long); err != nil {
			t.Fatal(err)
		}
	}
	for start := time.Now(); len(chromeDirUsers(used)) == 0; time.Sleep(10 * time.Millisecond) { // wall: hang guard (sleep starting)
		if time.Since(start) > 5*time.Second { // wall: hang guard
			t.Fatal("the user of", used, "never started")
		}
	}
	if n := sweepChromeDirs(tmp); n != 2 {
		t.Errorf("removed %d, want 2 (dead, old)", n)
	}
	for d, want := range map[string]bool{live: true, dead: false, old: false, fresh: true, used: true} {
		if _, err := os.Stat(d); (err == nil) != want {
			t.Errorf("%s: exists %v, want %v", d, err == nil, want)
		}
	}
	if _, err := lockChromeDir(live); err == nil {
		t.Error("a second lock on a live harness's dir succeeded")
	}
}

// chromeKind: a Chrome process's --type (main: the browser itself).
func chromeKind(pid int) string {
	cl, _ := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	for _, a := range strings.Split(string(cl), "\x00") {
		if v, ok := strings.CutPrefix(a, "--type="); ok {
			return v
		}
	}
	return "main"
}
