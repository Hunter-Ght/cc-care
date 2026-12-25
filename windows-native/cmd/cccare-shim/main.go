//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

const createNoWindow = 0x08000000

// cccare-shim.exe is copied as hostname.exe, ipconfig.exe, getmac.exe, wmic.exe, reg.exe
// inside envs/<env>/privacy/bin/ so spoofed hardware commands run without black cmd window flashes.
func main() {
	nodeBin := os.Getenv("CAC_NODE_BIN")
	deviceCmd := os.Getenv("CAC_DEVICE_COMMAND_JS")
	if nodeBin == "" || deviceCmd == "" {
		os.Exit(1)
	}
	base := strings.ToLower(strings.TrimSuffix(filepath.Base(os.Args[0]), filepath.Ext(os.Args[0])))
	args := append([]string{deviceCmd, base}, os.Args[1:]...)

	cmd := exec.Command(nodeBin, args...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	// Scrub preload/report env vars so the shim node invocation does not recurse into privacy-hook.
	env := make([]string, 0, len(os.Environ()))
	for _, kv := range os.Environ() {
		upper := strings.ToUpper(kv)
		if strings.HasPrefix(upper, "NODE_OPTIONS=") ||
			strings.HasPrefix(upper, "BUN_OPTIONS=") ||
			strings.HasPrefix(upper, "CAC_PRIVACY_REPORT=") {
			continue
		}
		env = append(env, kv)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	if err := cmd.Run(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			os.Exit(ee.ExitCode())
		}
		os.Exit(1)
	}
}
