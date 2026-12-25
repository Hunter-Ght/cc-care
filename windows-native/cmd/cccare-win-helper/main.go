//go:build windows

package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"unsafe"
)

var (
	modKernel32 = syscall.NewLazyDLL("kernel32.dll")
	modAdvapi32 = syscall.NewLazyDLL("advapi32.dll")
	modIphlpapi = syscall.NewLazyDLL("iphlpapi.dll")
	modNtdll    = syscall.NewLazyDLL("ntdll.dll")

	procOpenProcess                                   = modKernel32.NewProc("OpenProcess")
	procGetProcessTimes                               = modKernel32.NewProc("GetProcessTimes")
	procQueryFullProcessImageNameW                    = modKernel32.NewProc("QueryFullProcessImageNameW")
	procReadProcessMemory                             = modKernel32.NewProc("ReadProcessMemory")
	procCreateJobObjectW                              = modKernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject                       = modKernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject                      = modKernel32.NewProc("AssignProcessToJobObject")
	procGetFileAttributesW                            = modKernel32.NewProc("GetFileAttributesW")
	procLocalFree                                     = modKernel32.NewProc("LocalFree")
	procNtQueryInformationProcess                     = modNtdll.NewProc("NtQueryInformationProcess")
	procGetAdaptersAddresses                          = modIphlpapi.NewProc("GetAdaptersAddresses")
	procGetBestRoute2                                 = modIphlpapi.NewProc("GetBestRoute2")
	procOpenProcessToken                              = modAdvapi32.NewProc("OpenProcessToken")
	procGetTokenInformation                           = modAdvapi32.NewProc("GetTokenInformation")
	procConvertSidToStringSidW                        = modAdvapi32.NewProc("ConvertSidToStringSidW")
	procConvertStringSecurityDescriptorToSecurityDesc = modAdvapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")
	procGetSecurityDescriptorDacl                     = modAdvapi32.NewProc("GetSecurityDescriptorDacl")
	procSetNamedSecurityInfoW                         = modAdvapi32.NewProc("SetNamedSecurityInfoW")
	procGetNamedSecurityInfoW                         = modAdvapi32.NewProc("GetNamedSecurityInfoW")
	procGetAce                                        = modAdvapi32.NewProc("GetAce")
	procGetSecurityDescriptorControl                  = modAdvapi32.NewProc("GetSecurityDescriptorControl")
)

const (
	processQueryLimitedInformation = 0x1000
	processQueryInformation        = 0x0400
	processVMRead                  = 0x0010

	fileAttributeReparsePoint = 0x00000400

	tokenQuery = 0x0008
	tokenUser  = 1

	seFileObject                  = 1
	ownerSecurityInformation      = 0x00000001
	daclSecurityInformation       = 0x00000004
	protectedDaclSecurityInfo     = 0x80000000
	sddlRevision1                 = 1
	jobObjectExtendedLimitInfo    = 9
	jobObjectLimitKillOnJobClose  = 0x00002000
	afInet                        = 2
	gaaFlagSkipAnycast            = 0x0002
	gaaFlagSkipMulticast          = 0x0004
	gaaFlagSkipDnsServer          = 0x0008
	ifOperStatusUp                = 1
	ifTypeSoftwareLoopback        = 24
	createNoWindow                = 0x08000000
	createBreakawayFromJob        = 0x01000000
)

var virtualAdapterPattern = regexp.MustCompile(`(?i)(wintun|wireguard|tap-windows|tap\b|\btun\b|tailscale|zerotier|vethernet|hyper-v|vmware|virtualbox|vbox|bluetooth|loopback|clash|mihomo|sing-box|nekoray|shadowsocks|v2ray|openvpn|nordlynx|warp|cloudflare|teredo|isatap|6to4|kernel debug|miniport|npcap)`)

func die(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func writeJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		die("json encode error: %v", err)
	}
}

func currentUserSID() (string, error) {
	var tok syscall.Handle
	curr, err := syscall.GetCurrentProcess()
	if err != nil {
		return "", err
	}
	r1, _, e1 := procOpenProcessToken.Call(uintptr(curr), tokenQuery, uintptr(unsafe.Pointer(&tok)))
	if r1 == 0 {
		return "", e1
	}
	defer syscall.CloseHandle(tok)

	var needed uint32
	procGetTokenInformation.Call(uintptr(tok), tokenUser, 0, 0, uintptr(unsafe.Pointer(&needed)))
	if needed == 0 {
		return "", fmt.Errorf("empty token user info")
	}
	buf := make([]byte, needed)
	r1, _, e1 = procGetTokenInformation.Call(uintptr(tok), tokenUser, uintptr(unsafe.Pointer(&buf[0])), uintptr(needed), uintptr(unsafe.Pointer(&needed)))
	if r1 == 0 {
		return "", e1
	}
	type sidAndAttributes struct {
		Sid        uintptr
		Attributes uint32
	}
	user := (*sidAndAttributes)(unsafe.Pointer(&buf[0]))
	var strPtr *uint16
	r1, _, e1 = procConvertSidToStringSidW.Call(user.Sid, uintptr(unsafe.Pointer(&strPtr)))
	if r1 == 0 {
		return "", e1
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(strPtr)))
	return syscall.UTF16ToString((*[256]uint16)(unsafe.Pointer(strPtr))[:]), nil
}

// 1. process-identity <pid>
// Returns exact 64-bit FILETIME CreationTime + executable path to prevent PID reuse.
func cmdProcessIdentity(pidStr string) {
	pid64, err := strconv.ParseUint(pidStr, 10, 32)
	if err != nil || pid64 == 0 {
		die("invalid pid")
	}
	h, _, e1 := procOpenProcess.Call(processQueryLimitedInformation, 0, uintptr(pid64))
	if h == 0 {
		die("open process failed: %v", e1)
	}
	defer syscall.CloseHandle(syscall.Handle(h))

	var creation, exitT, kernelT, userT syscall.Filetime
	r1, _, e1 := procGetProcessTimes.Call(
		h,
		uintptr(unsafe.Pointer(&creation)),
		uintptr(unsafe.Pointer(&exitT)),
		uintptr(unsafe.Pointer(&kernelT)),
		uintptr(unsafe.Pointer(&userT)),
	)
	if r1 == 0 {
		die("GetProcessTimes failed: %v", e1)
	}
	// A process object outlives its process while any handle is open; an exit
	// time means it has ended and must never be reported as a live identity.
	if exitT.HighDateTime != 0 || exitT.LowDateTime != 0 {
		die("process exited")
	}
	ft := (uint64(creation.HighDateTime) << 32) | uint64(creation.LowDateTime)
	// Convert Windows FILETIME (100ns since 1601-01-01) to Unix seconds + microseconds
	const epochDiff100ns = 116444736000000000
	var unixSec, unixUsec uint64
	if ft >= epochDiff100ns {
		rel := ft - epochDiff100ns
		unixSec = rel / 10000000
		unixUsec = (rel % 10000000) / 10
	}

	var nameBuf [1024]uint16
	size := uint32(len(nameBuf))
	exe := ""
	r2, _, _ := procQueryFullProcessImageNameW.Call(h, 0, uintptr(unsafe.Pointer(&nameBuf[0])), uintptr(unsafe.Pointer(&size)))
	if r2 != 0 && size > 0 {
		exe = syscall.UTF16ToString(nameBuf[:size])
	}
	if unixSec == 0 {
		die("process creation time unavailable")
	}
	// Same format as the macOS process-identity helper: proc-start:<sec>:<usec>.
	if len(os.Args) > 3 && os.Args[3] == "--json" {
		writeJSON(map[string]any{
			"pid":          pid64,
			"creationTime": ft,
			"birth":        fmt.Sprintf("proc-start:%d:%d", unixSec, unixUsec),
			"executable":   exe,
		})
		return
	}
	fmt.Printf("proc-start:%d:%d\n", unixSec, unixUsec)
}

// 2. process-cmdline <pid>
// Reads exact command line directly from the target process PEB via NtQueryInformationProcess + ReadProcessMemory.
func cmdProcessCmdline(pidStr string) {
	pid64, err := strconv.ParseUint(pidStr, 10, 32)
	if err != nil || pid64 == 0 {
		die("invalid pid")
	}
	h, _, e1 := procOpenProcess.Call(processQueryInformation|processVMRead, 0, uintptr(pid64))
	if h == 0 {
		die("open process failed: %v", e1)
	}
	defer syscall.CloseHandle(syscall.Handle(h))

	type processBasicInfo struct {
		Reserved1       uintptr
		PebBaseAddress  uintptr
		Reserved2       [2]uintptr
		UniqueProcessId uintptr
		Reserved3       uintptr
	}
	var pbi processBasicInfo
	var retLen uint32
	status, _, _ := procNtQueryInformationProcess.Call(h, 0, uintptr(unsafe.Pointer(&pbi)), unsafe.Sizeof(pbi), uintptr(unsafe.Pointer(&retLen)))
	if status != 0 || pbi.PebBaseAddress == 0 {
		die("NtQueryInformationProcess failed: 0x%x", status)
	}

	// On Windows amd64: PEB + 0x20 = ProcessParameters (RTL_USER_PROCESS_PARAMETERS*)
	// RTL_USER_PROCESS_PARAMETERS + 0x70 = CommandLine (UNICODE_STRING: Length uint16, MaxLength uint16, pad uint32, Buffer uintptr)
	var procParams uintptr
	var bytesRead uintptr
	r1, _, e1 := procReadProcessMemory.Call(h, pbi.PebBaseAddress+0x20, uintptr(unsafe.Pointer(&procParams)), unsafe.Sizeof(procParams), uintptr(unsafe.Pointer(&bytesRead)))
	if r1 == 0 || procParams == 0 {
		die("read ProcessParameters failed: %v", e1)
	}
	type unicodeString struct {
		Length        uint16
		MaximumLength uint16
		_             uint32
		Buffer        uintptr
	}
	var cmdUS unicodeString
	r1, _, e1 = procReadProcessMemory.Call(h, procParams+0x70, uintptr(unsafe.Pointer(&cmdUS)), unsafe.Sizeof(cmdUS), uintptr(unsafe.Pointer(&bytesRead)))
	if r1 == 0 || cmdUS.Buffer == 0 || cmdUS.Length == 0 || cmdUS.Length > 32768 {
		die("read CommandLine UNICODE_STRING failed: %v", e1)
	}
	raw := make([]uint16, cmdUS.Length/2)
	r1, _, e1 = procReadProcessMemory.Call(h, cmdUS.Buffer, uintptr(unsafe.Pointer(&raw[0])), uintptr(cmdUS.Length), uintptr(unsafe.Pointer(&bytesRead)))
	if r1 == 0 {
		die("read CommandLine buffer failed: %v", e1)
	}
	fmt.Println(syscall.UTF16ToString(raw))
}

// IP_ADAPTER_ADDRESSES_LH subset for amd64 Windows
type socketAddress struct {
	Sockaddr       uintptr
	SockaddrLength int32
	_              int32
}

type ipAdapterUnicastAddress struct {
	Length             uint32
	Flags              uint32
	Next               *ipAdapterUnicastAddress
	Address            socketAddress
	PrefixOrigin       int32
	SuffixOrigin       int32
	DadState           int32
	ValidLifetime      uint32
	PreferredLifetime  uint32
	LeaseLifetime      uint32
	OnLinkPrefixLength uint8
}

type ipAdapterAddresses struct {
	Length                uint32
	IfIndex               uint32
	Next                  *ipAdapterAddresses
	AdapterName           *byte
	FirstUnicastAddress   *ipAdapterUnicastAddress
	FirstAnycastAddress   uintptr
	FirstMulticastAddress uintptr
	FirstDnsServerAddress uintptr
	DnsSuffix             *uint16
	Description           *uint16
	FriendlyName          *uint16
	PhysicalAddress       [8]byte
	PhysicalAddressLength uint32
	Flags                 uint32
	Mtu                   uint32
	IfType                uint32
	OperStatus            uint32
	Ipv6IfIndex           uint32
	ZoneIndices           [16]uint32
	FirstPrefix           uintptr
	TransmitLinkSpeed     uint64
	ReceiveLinkSpeed      uint64
	FirstWinsServer       uintptr
	FirstGatewayAddress   uintptr
	Ipv4Metric            uint32
	Ipv6Metric            uint32
	Luid                  uint64
}

type adapterRecord struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	IfIndex     uint32   `json:"ifIndex"`
	Luid        uint64   `json:"luid"`
	IPv4        []string `json:"ipv4"`
	Virtual     bool     `json:"virtual"`
}

func utf16PtrToString(p *uint16) string {
	if p == nil {
		return ""
	}
	return syscall.UTF16ToString((*[512]uint16)(unsafe.Pointer(p))[:])
}

func enumeratePhysicalAdapters() ([]adapterRecord, error) {
	var size uint32 = 32768
	var buf []byte
	for i := 0; i < 4; i++ {
		buf = make([]byte, size)
		r1, _, _ := procGetAdaptersAddresses.Call(
			afInet,
			gaaFlagSkipAnycast|gaaFlagSkipMulticast|gaaFlagSkipDnsServer,
			0,
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(unsafe.Pointer(&size)),
		)
		if r1 == 0 {
			break
		}
		if r1 != 111 { // ERROR_BUFFER_OVERFLOW
			return nil, fmt.Errorf("GetAdaptersAddresses failed: %d", r1)
		}
	}
	var out []adapterRecord
	for cur := (*ipAdapterAddresses)(unsafe.Pointer(&buf[0])); cur != nil; cur = cur.Next {
		if cur.OperStatus != ifOperStatusUp || cur.IfType == ifTypeSoftwareLoopback {
			continue
		}
		name := utf16PtrToString(cur.FriendlyName)
		desc := utf16PtrToString(cur.Description)
		if name == "" {
			continue
		}
		var ips []string
		for u := cur.FirstUnicastAddress; u != nil; u = u.Next {
			if u.Address.Sockaddr == 0 || u.Address.SockaddrLength < 8 {
				continue
			}
			sa := (*syscall.RawSockaddrInet4)(unsafe.Pointer(u.Address.Sockaddr))
			if sa.Family != afInet {
				continue
			}
			ip := net.IPv4(sa.Addr[0], sa.Addr[1], sa.Addr[2], sa.Addr[3]).String()
			if strings.HasPrefix(ip, "169.254.") || strings.HasPrefix(ip, "127.") || strings.HasPrefix(ip, "198.18.") || strings.HasPrefix(ip, "198.19.") {
				continue
			}
			ips = append(ips, ip)
		}
		if len(ips) == 0 {
			continue
		}
		isVirt := virtualAdapterPattern.MatchString(name) || virtualAdapterPattern.MatchString(desc)
		out = append(out, adapterRecord{
			Name:        name,
			Description: desc,
			IfIndex:     cur.IfIndex,
			Luid:        cur.Luid,
			IPv4:        ips,
			Virtual:     isVirt,
		})
	}
	return out, nil
}

// 3. interfaces
func cmdInterfaces() {
	list, err := enumeratePhysicalAdapters()
	if err != nil {
		die("%v", err)
	}
	physical := make([]adapterRecord, 0, len(list))
	for _, a := range list {
		if !a.Virtual {
			physical = append(physical, a)
		}
	}
	writeJSON(map[string]any{"interfaces": physical})
}

// 4. route-check <interfaceName> <targetIPv4>
// Verifies using GetBestRoute2 bound to the chosen physical adapter LUID that a valid route exists
// and that the adapter is active, non-virtual, and holds a usable IPv4 address.
func cmdRouteCheck(ifaceName, targetIP string) {
	ip := net.ParseIP(targetIP).To4()
	if ip == nil {
		die("invalid target IPv4")
	}
	list, err := enumeratePhysicalAdapters()
	if err != nil {
		die("%v", err)
	}
	var chosen *adapterRecord
	for i := range list {
		if list[i].Name == ifaceName && !list[i].Virtual {
			chosen = &list[i]
			break
		}
	}
	if chosen == nil {
		die("physical interface not found or unavailable: %s", ifaceName)
	}
	// SOCKADDR_INET is 28 bytes (union of sockaddr_in / sockaddr_in6 / si_family)
	var dest [28]byte
	dest[0] = afInet // little-endian uint16(2)
	copy(dest[4:8], ip)

	var bestRoute [128]byte
	var bestSource [28]byte
	luid := chosen.Luid
	r1, _, _ := procGetBestRoute2.Call(
		uintptr(unsafe.Pointer(&luid)),
		uintptr(chosen.IfIndex),
		0,
		uintptr(unsafe.Pointer(&dest[0])),
		0,
		uintptr(unsafe.Pointer(&bestRoute[0])),
		uintptr(unsafe.Pointer(&bestSource[0])),
	)
	if r1 != 0 {
		die("GetBestRoute2 failed on %s for %s: error %d", ifaceName, targetIP, r1)
	}
	// MIB_IPFORWARD_ROW2: InterfaceLuid at offset 0 (uint64), InterfaceIndex at offset 8 (uint32)
	routeLuid := *(*uint64)(unsafe.Pointer(&bestRoute[0]))
	routeIfIndex := *(*uint32)(unsafe.Pointer(&bestRoute[8]))
	if routeLuid != chosen.Luid || routeIfIndex != chosen.IfIndex {
		die("route mismatch: expected interface %s (ifIndex=%d), got ifIndex=%d", ifaceName, chosen.IfIndex, routeIfIndex)
	}
	srcIP := net.IPv4(bestSource[4], bestSource[5], bestSource[6], bestSource[7]).String()
	writeJSON(map[string]any{
		"ok":            true,
		"interfaceName": chosen.Name,
		"ifIndex":       chosen.IfIndex,
		"sourceIP":      srcIP,
		"targetIP":      targetIP,
	})
}

func isReparsePoint(p string) (bool, error) {
	u, err := syscall.UTF16PtrFromString(p)
	if err != nil {
		return false, err
	}
	attrs, _, e1 := procGetFileAttributesW.Call(uintptr(unsafe.Pointer(u)))
	if attrs == 0xFFFFFFFF {
		return false, e1
	}
	return (attrs & fileAttributeReparsePoint) != 0, nil
}

// 5. protect-acl <path>
// Applies protected NTFS DACL allowing ONLY current user SID and SYSTEM full control (no inheritance, no Users/Everyone).
func cmdProtectACL(target string) {
	abs, err := filepath.Abs(target)
	if err != nil {
		die("invalid path: %v", err)
	}
	reparse, err := isReparsePoint(abs)
	if err != nil {
		die("stat path failed: %v", err)
	}
	if reparse {
		die("refusing to modify reparse point / symlink")
	}
	sid, err := currentUserSID()
	if err != nil {
		die("cannot read current user SID: %v", err)
	}
	// D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;<userSID>)
	sddl := fmt.Sprintf("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;%s)", sid)
	sddlPtr, _ := syscall.UTF16PtrFromString(sddl)
	var sd uintptr
	var sdLen uint32
	r1, _, e1 := procConvertStringSecurityDescriptorToSecurityDesc.Call(
		uintptr(unsafe.Pointer(sddlPtr)),
		sddlRevision1,
		uintptr(unsafe.Pointer(&sd)),
		uintptr(unsafe.Pointer(&sdLen)),
	)
	if r1 == 0 {
		die("ConvertStringSecurityDescriptor failed: %v", e1)
	}
	defer procLocalFree.Call(sd)

	var daclPresent, daclDefaulted int32
	var dacl uintptr
	r1, _, e1 = procGetSecurityDescriptorDacl.Call(sd, uintptr(unsafe.Pointer(&daclPresent)), uintptr(unsafe.Pointer(&dacl)), uintptr(unsafe.Pointer(&daclDefaulted)))
	if r1 == 0 || daclPresent == 0 {
		die("GetSecurityDescriptorDacl failed: %v", e1)
	}
	pathPtr, _ := syscall.UTF16PtrFromString(abs)
	res, _, _ := procSetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		daclSecurityInformation|protectedDaclSecurityInfo,
		0,
		0,
		dacl,
		0,
	)
	if res != 0 {
		die("SetNamedSecurityInfoW failed: error %d", res)
	}
	writeJSON(map[string]any{"ok": true, "path": abs, "ownerSid": sid})
}

// 6. verify-acl <path>
// Verifies target is not a reparse point and is owned by the current user SID (or SYSTEM/Administrators).
// verify-acl <path> [--protected]
// Passes only when the owner is the current user (or SYSTEM/Administrators)
// and every ACE that grants access to this object names the current user,
// SYSTEM or Administrators. Inherit-only ACEs do not apply to the object and
// are ignored. With --protected the DACL must also block inheritance (used for
// the CC Care home directory, whose DACL everything below inherits).
func cmdVerifyACL(target string, requireProtected bool) {
	abs, err := filepath.Abs(target)
	if err != nil {
		die("invalid path: %v", err)
	}
	reparse, err := isReparsePoint(abs)
	if err != nil {
		die("stat failed: %v", err)
	}
	if reparse {
		die("reparse point / symlink refused")
	}
	sid, err := currentUserSID()
	if err != nil {
		die("currentUserSID failed: %v", err)
	}
	allowed := map[string]bool{sid: true, "S-1-5-18": true, "S-1-5-32-544": true}
	pathPtr, _ := syscall.UTF16PtrFromString(abs)
	var ownerSid, dacl, sd uintptr
	res, _, _ := procGetNamedSecurityInfoW.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		seFileObject,
		ownerSecurityInformation|daclSecurityInformation,
		uintptr(unsafe.Pointer(&ownerSid)),
		0,
		uintptr(unsafe.Pointer(&dacl)),
		0,
		uintptr(unsafe.Pointer(&sd)),
	)
	if res != 0 {
		die("GetNamedSecurityInfoW failed: %d", res)
	}
	defer procLocalFree.Call(sd)
	ownerStr, err := sidString(ownerSid)
	if err != nil {
		die("%v", err)
	}
	if !allowed[ownerStr] {
		die("owner mismatch: %s != %s", ownerStr, sid)
	}
	if dacl == 0 {
		die("null DACL grants everyone access")
	}
	if requireProtected {
		var control uint16
		var revision uint32
		r1, _, e1 := procGetSecurityDescriptorControl.Call(sd, uintptr(unsafe.Pointer(&control)), uintptr(unsafe.Pointer(&revision)))
		if r1 == 0 {
			die("GetSecurityDescriptorControl failed: %v", e1)
		}
		const seDaclProtected = 0x1000
		if control&seDaclProtected == 0 {
			die("DACL inherits from the parent directory")
		}
	}
	// ACL header: revision(1) sbz1(1) size(2) aceCount(2) sbz2(2)
	aceCount := *(*uint16)(unsafe.Pointer(dacl + 4))
	for i := uint16(0); i < aceCount; i++ {
		var ace uintptr
		r1, _, e1 := procGetAce.Call(dacl, uintptr(i), uintptr(unsafe.Pointer(&ace)))
		if r1 == 0 {
			die("GetAce failed: %v", e1)
		}
		aceType := *(*uint8)(unsafe.Pointer(ace))
		aceFlags := *(*uint8)(unsafe.Pointer(ace + 1))
		const inheritOnly = 0x08
		if aceFlags&inheritOnly != 0 {
			continue
		}
		switch aceType {
		case 1, 6, 10, 12: // access denied variants only narrow access
			continue
		case 0, 9: // ACCESS_ALLOWED, ACCESS_ALLOWED_CALLBACK: SID at offset 8
			who, err := sidString(ace + 8)
			if err != nil {
				die("%v", err)
			}
			if !allowed[who] {
				die("access granted to another account: %s", who)
			}
		default: // object ACEs and anything else: not expected on private files
			die("unsupported ACE type %d", aceType)
		}
	}
	writeJSON(map[string]any{"ok": true, "ownerSid": ownerStr, "currentSid": sid, "reparse": false, "protected": requireProtected})
}

func sidString(sid uintptr) (string, error) {
	var p *uint16
	r1, _, e1 := procConvertSidToStringSidW.Call(sid, uintptr(unsafe.Pointer(&p)))
	if r1 == 0 {
		return "", fmt.Errorf("ConvertSidToStringSidW failed: %v", e1)
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(p)))
	return syscall.UTF16ToString((*[256]uint16)(unsafe.Pointer(p))[:]), nil
}

// 7. job-run <exe> [args...]
// Runs a child process inside a Kill-On-Close Job Object with CREATE_NO_WINDOW so
// Guard and its child Mihomo die cleanly together without leaving orphan processes.
func cmdJobRun(args []string) {
	if len(args) < 1 {
		die("usage: job-run <exe> [args...]")
	}
	job, _, e1 := procCreateJobObjectW.Call(0, 0)
	if job == 0 {
		die("CreateJobObjectW failed: %v", e1)
	}
	defer syscall.CloseHandle(syscall.Handle(job))

	type jobBasicLimitInfo struct {
		PerProcessUserTimeLimit int64
		PerJobUserTimeLimit     int64
		LimitFlags              uint32
		_                       uint32
		MinimumWorkingSetSize   uintptr
		MaximumWorkingSetSize   uintptr
		ActiveProcessLimit      uint32
		_                       uint32
		Affinity                uintptr
		PriorityClass           uint32
		SchedulingClass         uint32
	}
	type ioCounters struct {
		ReadOperationCount  uint64
		WriteOperationCount uint64
		OtherOperationCount uint64
		ReadTransferCount   uint64
		WriteTransferCount  uint64
		OtherTransferCount  uint64
	}
	type jobExtendedLimitInfo struct {
		BasicLimitInformation jobBasicLimitInfo
		IoInfo                ioCounters
		ProcessMemoryLimit    uintptr
		JobMemoryLimit        uintptr
		PeakProcessMemoryUsed uintptr
		PeakJobMemoryUsed     uintptr
	}
	var info jobExtendedLimitInfo
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	r1, _, e1 := procSetInformationJobObject.Call(job, jobObjectExtendedLimitInfo, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info))
	if r1 == 0 {
		die("SetInformationJobObject failed: %v", e1)
	}

	cmd := exec.Command(args[0], args[1:]...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Stdin = os.Stdin
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow | createBreakawayFromJob,
	}
	if err := cmd.Start(); err != nil {
		// Retry without breakaway if parent job forbids breakaway (nested jobs work on Win8+).
		cmd.SysProcAttr.CreationFlags = createNoWindow
		if err2 := cmd.Start(); err2 != nil {
			die("start child failed: %v", err2)
		}
	}
	// Assign child to kill-on-close Job Object (PROCESS_SET_QUOTA | PROCESS_TERMINATE = 0x0101).
	hProc, _, _ := procOpenProcess.Call(0x0101, 0, uintptr(cmd.Process.Pid))
	if hProc != 0 {
		procAssignProcessToJobObject.Call(job, hProc)
		syscall.CloseHandle(syscall.Handle(hProc))
	}
	if err := cmd.Wait(); err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			os.Exit(ee.ExitCode())
		}
		os.Exit(1)
	}
}

func main() {
	if len(os.Args) < 2 {
		die("usage: cccare-win-helper <process-identity|process-cmdline|interfaces|route-check|protect-acl|verify-acl|job-run> ...")
	}
	switch os.Args[1] {
	case "process-identity":
		if len(os.Args) < 3 {
			die("usage: process-identity <pid> [--json]")
		}
		cmdProcessIdentity(os.Args[2])
	case "process-cmdline":
		if len(os.Args) < 3 {
			die("usage: process-cmdline <pid>")
		}
		cmdProcessCmdline(os.Args[2])
	case "interfaces":
		cmdInterfaces()
	case "route-check":
		if len(os.Args) < 4 {
			die("usage: route-check <interfaceName> <targetIPv4>")
		}
		cmdRouteCheck(os.Args[2], os.Args[3])
	case "protect-acl":
		if len(os.Args) < 3 {
			die("usage: protect-acl <path>")
		}
		cmdProtectACL(os.Args[2])
	case "verify-acl":
		if len(os.Args) < 3 {
			die("usage: verify-acl <path> [--protected]")
		}
		cmdVerifyACL(os.Args[2], len(os.Args) > 3 && os.Args[3] == "--protected")
	case "job-run":
		cmdJobRun(os.Args[2:])
	default:
		die("unknown subcommand: %s", os.Args[1])
	}
}
