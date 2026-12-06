package main

// Chrome's processes never outlive the harness (tk_680ac905: two orphaned
// headless Chromes, 9 children each, ran 4 days under init on a shared server
// and 62 user-data-dirs piled up in /tmp). On Linux:
//   - Chrome starts in its own process group, and closing, killing or a failed
//     launch kills the whole group (the zygote, GPU, utility and renderer
//     processes too, not only the main one).
//   - A watchdog (sh, in its own process group) holds the read end of a pipe
//     whose write end only the harness has. When the harness dies however it
//     dies (a go test timeout, SIGKILL, a CI cancel) the kernel closes that end,
//     and the watchdog kills Chrome's group and removes its user-data-dir.
//     Not Pdeathsig: Chrome clears its own (prctl PR_SET_PDEATHSIG; set on the
//     launch, the browser process still outlived a SIGKILLed harness).
//   - Each user-data-dir holds a lock file the harness keeps flocked while the
//     browser lives (the fd is close-on-exec, so Chrome never holds it). A
//     SIGKILLed harness can't remove its dir, so every launch sweeps: a dir
//     whose lock is free has no harness, so any process still using it is
//     killed and the dir removed.

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

func chromeSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}

// watchChrome starts Chrome's watchdog: when the harness dies, it kills the
// process group p leads and removes dir. stop ends the watchdog without it
// doing anything (the harness ends Chrome itself): call it before killing
// Chrome, so the watchdog never signals a process group id after Chrome's
// is gone.
func watchChrome(p *os.Process, dir string) (stop func(), err error) {
	r, w, err := os.Pipe() // close-on-exec: no other child inherits the write end
	if err != nil {
		return nil, err
	}
	wd := exec.Command("sh", "-c", `cat >/dev/null; kill -KILL "-$1" 2>/dev/null; rm -rf -- "$2"`, "cs-sim-chrome-watchdog", strconv.Itoa(p.Pid), dir)
	wd.Stdin = r
	// Its own group: a Ctrl-C to the terminal's group must not end it before
	// the harness's own handler ran.
	wd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	err = wd.Start()
	r.Close()
	if err != nil {
		w.Close()
		return nil, err
	}
	return func() {
		_ = wd.Process.Kill()
		_ = wd.Wait()
		w.Close()
	}, nil
}

// killChrome kills Chrome's whole process group (Setpgid: its pgid is its pid).
func killChrome(p *os.Process) {
	if p == nil {
		return
	}
	if err := syscall.Kill(-p.Pid, syscall.SIGKILL); err != nil {
		_ = p.Kill()
	}
}

const chromeLockName = "cs-sim.lock"

// lockChromeDir flocks dir's lock file for as long as the harness lives (or
// until the returned file is closed).
func lockChromeDir(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, chromeLockName), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// chromeDirUsers: the pids whose command line names dir as --user-data-dir.
func chromeDirUsers(dir string) []int {
	want := []byte("--user-data-dir=" + dir + "\x00")
	ents, _ := os.ReadDir("/proc")
	var pids []int
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		cl, err := os.ReadFile("/proc/" + e.Name() + "/cmdline")
		if err == nil && bytes.Contains(append(cl, 0), want) {
			pids = append(pids, pid)
		}
	}
	return pids
}

// staleUnlocked: a dir with no lock file (one made before the lock existed, or
// one a harness made a moment ago and is about to lock) counts as stale only
// once this old.
const staleUnlocked = time.Minute

// sweepChromeDirs removes every cs-sim-chrome-* dir under tmp that no live
// harness holds. A locked dir's processes are killed first (their harness is
// gone); a dir with no lock file is removed only if no process uses it: it may
// be a live harness's from before the lock (another checkout's cmd/sim). It
// returns how many it removed.
func sweepChromeDirs(tmp string) int {
	dirs, _ := filepath.Glob(filepath.Join(tmp, "cs-sim-chrome-*"))
	n := 0
	for _, dir := range dirs {
		f, err := os.OpenFile(filepath.Join(dir, chromeLockName), os.O_RDWR, 0)
		switch {
		case err == nil:
			locked := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil
			if locked { // a live harness owns it
				f.Close()
				continue
			}
		case os.IsNotExist(err):
			st, serr := os.Stat(dir)
			if serr != nil || time.Since(st.ModTime()) < staleUnlocked || len(chromeDirUsers(dir)) > 0 { // wall: a dir's age on disk
				continue
			}
		default:
			continue
		}
		for _, pid := range chromeDirUsers(dir) {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
		if os.RemoveAll(dir) == nil {
			n++
		}
		if f != nil {
			f.Close()
		}
	}
	return n
}
