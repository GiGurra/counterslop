//go:build !linux

package main

// Off Linux there is no watchdog or /proc: Chrome is killed (main process
// only) and its dir removed when the harness closes it (chromeproc_linux.go).

import (
	"os"
	"syscall"
)

func chromeSysProcAttr() *syscall.SysProcAttr { return nil }

func killChrome(p *os.Process) {
	if p != nil {
		_ = p.Kill()
	}
}

func lockChromeDir(dir string) (*os.File, error) { return nil, nil }

func sweepChromeDirs(tmp string) int { return 0 }

func watchChrome(p *os.Process, dir string) (stop func(), err error) { return func() {}, nil }
