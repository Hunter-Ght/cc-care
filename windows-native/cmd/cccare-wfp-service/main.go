//go:build windows

package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

var (
	modFwpuclnt = syscall.NewLazyDLL("fwpuclnt.dll")
	modAdvapi32 = syscall.NewLazyDLL("advapi32.dll")
	modKernel32 = syscall.NewLazyDLL("kernel32.dll")

	procFwpmEngineOpen0        = modFwpuclnt.NewProc("FwpmEngineOpen0")
	procFwpmEngineClose0       = modFwpuclnt.NewProc("FwpmEngineClose0")
	procFwpmTransactionBegin0  = modFwpuclnt.NewProc("FwpmTransactionBegin0")
	procFwpmTransactionCommit0 = modFwpuclnt.NewProc("FwpmTransactionCommit0")
	procFwpmTransactionAbort0  = modFwpuclnt.NewProc("FwpmTransactionAbort0")
	procFwpmProviderAdd0       = modFwpuclnt.NewProc("FwpmProviderAdd0")
	procFwpmProviderDeleteByK0 = modFwpuclnt.NewProc("FwpmProviderDeleteByKey0")
	procFwpmSubLayerAdd0       = modFwpuclnt.NewProc("FwpmSubLayerAdd0")
	procFwpmSubLayerDeleteByK0 = modFwpuclnt.NewProc("FwpmSubLayerDeleteByKey0")
	procFwpmGetAppIdFromFile0  = modFwpuclnt.NewProc("FwpmGetAppIdFromFileName0")
	procFwpmFilterAdd0         = modFwpuclnt.NewProc("FwpmFilterAdd0")
	procFwpmFilterDeleteById0  = modFwpuclnt.NewProc("FwpmFilterDeleteById0")
	procFwpmFilterGetById0     = modFwpuclnt.NewProc("FwpmFilterGetById0")
	procFwpmFreeMemory0        = modFwpuclnt.NewProc("FwpmFreeMemory0")

	procOpenSCManagerW           = modAdvapi32.NewProc("OpenSCManagerW")
	procCloseServiceHandle       = modAdvapi32.NewProc("CloseServiceHandle")
	procCreateServiceW           = modAdvapi32.NewProc("CreateServiceW")
	procOpenServiceW             = modAdvapi32.NewProc("OpenServiceW")
	procStartServiceW            = modAdvapi32.NewProc("StartServiceW")
	procControlService           = modAdvapi32.NewProc("ControlService")
	procDeleteService            = modAdvapi32.NewProc("DeleteService")
	procQueryServiceStatus       = modAdvapi32.NewProc("QueryServiceStatus")
	procStartServiceCtrlDispW    = modAdvapi32.NewProc("StartServiceCtrlDispatcherW")
	procRegisterServiceCtrlHandW = modAdvapi32.NewProc("RegisterServiceCtrlHandlerW")
	procSetServiceStatus         = modAdvapi32.NewProc("SetServiceStatus")
	procConvertStringSDToSDW     = modAdvapi32.NewProc("ConvertStringSecurityDescriptorToSecurityDescriptorW")

	procCreateNamedPipeW    = modKernel32.NewProc("CreateNamedPipeW")
	procConnectNamedPipe    = modKernel32.NewProc("ConnectNamedPipe")
	procDisconnectNamedPipe = modKernel32.NewProc("DisconnectNamedPipe")
	procLocalFree           = modKernel32.NewProc("LocalFree")
	procGetFileAttributesW  = modKernel32.NewProc("GetFileAttributesW")
)

const (
	serviceName        = "CCCareNetGuard"
	serviceDisplayName = "CC Care Network Isolation Guard (WFP)"
	controlPipeName    = `\\.\pipe\cccare-wfp-ctl`
	rpcCAuthnWinNT     = 10

	fwpMatchEqual = 0

	fwpUint8             = 1
	fwpUint16            = 2
	fwpUint32            = 3
	fwpByteBlobType      = 10
	fwpV4AddrMask        = 15
	fwpActionBlock       = 0x00001001
	fwpActionPermit      = 0x00001002
	fwpmFilterPersistent = 0x00000001
	fwpmProviderPersist  = 0x00000001
	fwpmSubLayerPersist  = 0x00000001
	fwpErrAlreadyExists  = 0x80320009
	fwpErrNotFound       = 0x80320003
	fwpErrProviderNotFnd = 0x80320005
	fwpErrSubLayerNotFnd = 0x80320007

	scManagerAllAccess    = 0xF003F
	scManagerConnect      = 0x0001
	serviceAllAccess      = 0xF01FF
	serviceQueryStatus    = 0x0004
	serviceWin32OwnProc   = 0x00000010
	serviceAutoStart      = 0x00000002
	serviceErrorNormal    = 0x00000001
	serviceControlStop    = 0x00000001
	serviceStopped        = 1
	serviceStartPending   = 2
	serviceStopPending    = 3
	serviceRunning        = 4
	serviceAcceptStop     = 0x00000001
	serviceAcceptShutdown = 0x00000004

	pipeAccessDuplex       = 0x00000003
	pipeTypeMessage        = 0x00000004
	pipeReadModeMessage    = 0x00000002
	pipeWait               = 0x00000000
	pipeRejectRemoteClient = 0x00000008
	pipeUnlimitedInstances = 255
	errorPipeConnected     = 535

	fileAttrReparsePoint = 0x00000400
)

type guid struct {
	Data1 uint32
	Data2 uint16
	Data3 uint16
	Data4 [8]byte
}

// Fixed CC Care WFP Provider & SubLayer GUIDs (dedicated namespace; never touches Windows Firewall).
var (
	ccCareProviderKey = guid{0x7c8e51b4, 0x3b91, 0x4e7a, [8]byte{0x91, 0x42, 0x6a, 0x2c, 0x19, 0x8b, 0x55, 0x01}}
	ccCareSubLayerKey = guid{0x7c8e51b4, 0x3b91, 0x4e7a, [8]byte{0x91, 0x42, 0x6a, 0x2c, 0x19, 0x8b, 0x55, 0x02}}

	// Standard Windows WFP ALE Layer GUIDs
	layerAleAuthConnectV4    = guid{0xc38d57d1, 0x05a7, 0x4c33, [8]byte{0x90, 0x4f, 0x7f, 0xbc, 0xee, 0xe6, 0x0e, 0x82}}
	layerAleAuthConnectV6    = guid{0x4a72393b, 0x319f, 0x44bc, [8]byte{0x84, 0xc3, 0xba, 0x54, 0xdc, 0xb3, 0xb6, 0xb4}}
	layerAleAuthRecvAcceptV4 = guid{0xe1cd9fe7, 0xf4b5, 0x4273, [8]byte{0x96, 0xc0, 0x59, 0x2e, 0x48, 0x7b, 0x86, 0x50}}
	layerAleAuthRecvAcceptV6 = guid{0xa3b42c97, 0x9f04, 0x4672, [8]byte{0xb8, 0x7e, 0xce, 0xe9, 0xc4, 0x83, 0x25, 0x7f}}
	layerAleAuthListenV4     = guid{0x88bb5dad, 0x76d7, 0x4227, [8]byte{0x9c, 0x71, 0xdf, 0x0a, 0x3e, 0xd7, 0xbe, 0x7e}}
	layerAleAuthListenV6     = guid{0x7ac9de24, 0x17dd, 0x4814, [8]byte{0xb4, 0xbd, 0xa9, 0xfb, 0xc9, 0x5a, 0x32, 0x1b}}

	// Standard Windows WFP Condition Field GUIDs
	condAleAppId        = guid{0xd78e1e87, 0x8644, 0x4ea5, [8]byte{0x94, 0x37, 0xd8, 0x09, 0xec, 0xef, 0xc9, 0x71}}
	condIpRemoteAddress = guid{0xb235ae9a, 0x1d64, 0x49b8, [8]byte{0xa4, 0x4c, 0x5f, 0xf3, 0xd9, 0x09, 0x50, 0x45}}
	condIpLocalAddress  = guid{0xd9ee00de, 0xc1ef, 0x4617, [8]byte{0xbf, 0xe3, 0xff, 0xd8, 0xf5, 0xa0, 0x89, 0x57}}
	condIpRemotePort    = guid{0xc35a604d, 0xd22b, 0x4e1a, [8]byte{0x91, 0xb4, 0x68, 0xf6, 0x74, 0xdd, 0x67, 0x4b}}
	condIpProtocol      = guid{0x3971ef2b, 0x623e, 0x4f9a, [8]byte{0x8c, 0xb1, 0x6e, 0x79, 0xb8, 0x06, 0xb9, 0xa7}}
)

type fwpByteBlob struct {
	Size uint32
	_    uint32
	Data uintptr
}

type fwpmDisplayData0 struct {
	Name        *uint16
	Description *uint16
}

type fwpmProvider0 struct {
	ProviderKey  guid
	DisplayData  fwpmDisplayData0
	Flags        uint32
	_            uint32
	ProviderData fwpByteBlob
	ServiceName  *uint16
}

type fwpmSubLayer0 struct {
	SubLayerKey  guid
	DisplayData  fwpmDisplayData0
	Flags        uint32
	_            uint32
	ProviderKey  *guid
	ProviderData fwpByteBlob
	Weight       uint16
	_            [6]byte
}

type fwpValue0 struct {
	Type  uint32
	_     uint32
	Value uint64
}

type fwpV4AddrAndMask struct {
	Addr uint32
	Mask uint32
}

type fwpmFilterCondition0 struct {
	FieldKey       guid
	MatchType      uint32
	_              uint32
	ConditionValue fwpValue0
}

type fwpmAction0 struct {
	Type       uint32
	FilterType guid
}

type fwpmFilter0 struct {
	FilterKey           guid
	DisplayData         fwpmDisplayData0
	Flags               uint32
	_                   uint32
	ProviderKey         *guid
	ProviderData        fwpByteBlob
	LayerKey            guid
	SubLayerKey         guid
	Weight              fwpValue0
	NumFilterConditions uint32
	_                   uint32
	FilterCondition     *fwpmFilterCondition0
	Action              fwpmAction0
	_                   uint32
	ProviderContextKey  guid
	Reserved            *guid
	FilterId            uint64
	EffectiveWeight     fwpValue0
}

type envBinding struct {
	Environment         string   `json:"environment"`
	GuardPort           int      `json:"guardPort"`
	DenyPorts           []int    `json:"denyPorts,omitempty"`
	AllowLoopbackTCP    bool     `json:"allowLoopbackTcp"`
	AllowLoopbackListen bool     `json:"allowLoopbackListen"`
	Executables         []string `json:"executables"`
	ExecutableHashes    []string `json:"executableHashes"`
	FilterIDs           []uint64 `json:"filterIds"`
	UpdatedAt           string   `json:"updatedAt"`
}

type bindingStore struct {
	Schema   int                   `json:"schema"`
	Bindings map[string]envBinding `json:"bindings"`
}

var (
	envNamePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	storeMu        sync.Mutex
)

func stateDir() string {
	pd := os.Getenv("ProgramData")
	if pd == "" {
		pd = `C:\ProgramData`
	}
	return filepath.Join(pd, serviceName)
}

func storePath() string {
	return filepath.Join(stateDir(), "bindings.json")
}

func loadStore() bindingStore {
	s := bindingStore{Schema: 1, Bindings: map[string]envBinding{}}
	data, err := os.ReadFile(storePath())
	if err != nil {
		return s
	}
	_ = json.Unmarshal(data, &s)
	if s.Bindings == nil {
		s.Bindings = map[string]envBinding{}
	}
	return s
}

func saveStore(s bindingStore) error {
	if err := os.MkdirAll(stateDir(), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := storePath() + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, storePath())
}

func utf16Ptr(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func openWfpEngine() (uintptr, error) {
	var handle uintptr
	r1, _, _ := procFwpmEngineOpen0.Call(0, rpcCAuthnWinNT, 0, 0, uintptr(unsafe.Pointer(&handle)))
	if r1 != 0 {
		return 0, fmt.Errorf("FwpmEngineOpen0 failed: 0x%x", r1)
	}
	return handle, nil
}

func ensureProviderAndSubLayer(engine uintptr) error {
	prov := fwpmProvider0{
		ProviderKey: ccCareProviderKey,
		DisplayData: fwpmDisplayData0{
			Name:        utf16Ptr("CC Care Network Guard"),
			Description: utf16Ptr("AppID-scoped egress isolation for CC Care managed environments"),
		},
		Flags:       fwpmProviderPersist,
		ServiceName: utf16Ptr(serviceName),
	}
	r1, _, _ := procFwpmProviderAdd0.Call(engine, uintptr(unsafe.Pointer(&prov)), 0)
	if r1 != 0 && r1 != fwpErrAlreadyExists {
		return fmt.Errorf("FwpmProviderAdd0 failed: 0x%x", r1)
	}
	sub := fwpmSubLayer0{
		SubLayerKey: ccCareSubLayerKey,
		DisplayData: fwpmDisplayData0{
			Name:        utf16Ptr("CC Care Isolation Sublayer"),
			Description: utf16Ptr("High-priority sublayer permitting only Guard loopback and blocking direct egress"),
		},
		Flags:       fwpmSubLayerPersist,
		ProviderKey: &ccCareProviderKey,
		Weight:      0xFFFE,
	}
	r1, _, _ = procFwpmSubLayerAdd0.Call(engine, uintptr(unsafe.Pointer(&sub)), 0)
	if r1 != 0 && r1 != fwpErrAlreadyExists {
		return fmt.Errorf("FwpmSubLayerAdd0 failed: 0x%x", r1)
	}
	return nil
}

func sha256File(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func validateExe(p string) (string, string, error) {
	if !filepath.IsAbs(p) || !strings.HasSuffix(strings.ToLower(p), ".exe") {
		return "", "", fmt.Errorf("executable must be an absolute .exe path: %s", p)
	}
	clean := filepath.Clean(p)
	u := utf16Ptr(clean)
	attrs, _, e1 := procGetFileAttributesW.Call(uintptr(unsafe.Pointer(u)))
	if attrs == 0xFFFFFFFF {
		return "", "", fmt.Errorf("executable not found: %s (%v)", clean, e1)
	}
	if (attrs & fileAttrReparsePoint) != 0 {
		return "", "", fmt.Errorf("executable cannot be a symlink/reparse point: %s", clean)
	}
	h, err := sha256File(clean)
	if err != nil {
		return "", "", err
	}
	return clean, h, nil
}

func addFilter(engine uintptr, name string, layer guid, actionType uint32, weight uint8, conds []fwpmFilterCondition0, tag []byte) (uint64, error) {
	var id uint64
	f := fwpmFilter0{
		DisplayData: fwpmDisplayData0{
			Name:        utf16Ptr(name),
			Description: utf16Ptr("Managed by CC Care Network Guard"),
		},
		Flags:               fwpmFilterPersistent,
		ProviderKey:         &ccCareProviderKey,
		LayerKey:            layer,
		SubLayerKey:         ccCareSubLayerKey,
		Weight:              fwpValue0{Type: fwpUint8, Value: uint64(weight)},
		NumFilterConditions: uint32(len(conds)),
		Action:              fwpmAction0{Type: actionType},
	}
	if len(conds) > 0 {
		f.FilterCondition = &conds[0]
	}
	if len(tag) > 0 {
		f.ProviderData = fwpByteBlob{Size: uint32(len(tag)), Data: uintptr(unsafe.Pointer(&tag[0]))}
	}
	r1, _, _ := procFwpmFilterAdd0.Call(engine, uintptr(unsafe.Pointer(&f)), 0, uintptr(unsafe.Pointer(&id)))
	if r1 != 0 {
		return 0, fmt.Errorf("FwpmFilterAdd0(%s) failed: 0x%x", name, r1)
	}
	return id, nil
}

func bindEnv(req envBinding) (envBinding, error) {
	storeMu.Lock()
	defer storeMu.Unlock()

	if !envNamePattern.MatchString(req.Environment) {
		return envBinding{}, fmt.Errorf("invalid environment name")
	}
	if req.GuardPort < 1024 || req.GuardPort > 65535 {
		return envBinding{}, fmt.Errorf("invalid guardPort")
	}
	if len(req.Executables) == 0 || len(req.Executables) > 16 {
		return envBinding{}, fmt.Errorf("executables count must be 1..16")
	}
	cleanExes := make([]string, 0, len(req.Executables))
	hashes := make([]string, 0, len(req.Executables))
	for _, e := range req.Executables {
		c, h, err := validateExe(e)
		if err != nil {
			return envBinding{}, err
		}
		cleanExes = append(cleanExes, c)
		hashes = append(hashes, h)
	}

	engine, err := openWfpEngine()
	if err != nil {
		return envBinding{}, err
	}
	defer procFwpmEngineClose0.Call(engine)

	r1, _, _ := procFwpmTransactionBegin0.Call(engine, 0)
	if r1 != 0 {
		return envBinding{}, fmt.Errorf("FwpmTransactionBegin0 failed: 0x%x", r1)
	}
	committed := false
	defer func() {
		if !committed {
			procFwpmTransactionAbort0.Call(engine)
		}
	}()

	if err := ensureProviderAndSubLayer(engine); err != nil {
		return envBinding{}, err
	}

	st := loadStore()
	if prev, ok := st.Bindings[req.Environment]; ok {
		for _, fid := range prev.FilterIDs {
			procFwpmFilterDeleteById0.Call(engine, uintptr(fid))
		}
	}

	loopbackV4 := fwpV4AddrAndMask{Addr: 0x7F000001, Mask: 0xFFFFFFFF} // 127.0.0.1/32
	tag := []byte("cccare-env:" + req.Environment)
	filterIDs := make([]uint64, 0, len(cleanExes)*10)

	for _, exe := range cleanExes {
		var appIdPtr *fwpByteBlob
		r1, _, _ := procFwpmGetAppIdFromFile0.Call(uintptr(unsafe.Pointer(utf16Ptr(exe))), uintptr(unsafe.Pointer(&appIdPtr)))
		if r1 != 0 || appIdPtr == nil {
			return envBinding{}, fmt.Errorf("FwpmGetAppIdFromFileName0(%s) failed: 0x%x", exe, r1)
		}
		appCond := fwpmFilterCondition0{
			FieldKey:       condAleAppId,
			MatchType:      fwpMatchEqual,
			ConditionValue: fwpValue0{Type: fwpByteBlobType, Value: uint64(uintptr(unsafe.Pointer(appIdPtr)))},
		}
		tcpCond := fwpmFilterCondition0{
			FieldKey:       condIpProtocol,
			MatchType:      fwpMatchEqual,
			ConditionValue: fwpValue0{Type: fwpUint8, Value: 6}, // IPPROTO_TCP
		}
		loopRemoteCond := fwpmFilterCondition0{
			FieldKey:       condIpRemoteAddress,
			MatchType:      fwpMatchEqual,
			ConditionValue: fwpValue0{Type: fwpV4AddrMask, Value: uint64(uintptr(unsafe.Pointer(&loopbackV4)))},
		}
		loopLocalCond := fwpmFilterCondition0{
			FieldKey:       condIpLocalAddress,
			MatchType:      fwpMatchEqual,
			ConditionValue: fwpValue0{Type: fwpV4AddrMask, Value: uint64(uintptr(unsafe.Pointer(&loopbackV4)))},
		}

		// 1. High-priority BLOCK on denied internal engine/dev-accel loopback ports (weight 12).
		for _, dp := range req.DenyPorts {
			if dp < 1024 || dp > 65535 || dp == req.GuardPort {
				continue
			}
			portCond := fwpmFilterCondition0{
				FieldKey:       condIpRemotePort,
				MatchType:      fwpMatchEqual,
				ConditionValue: fwpValue0{Type: fwpUint16, Value: uint64(dp)},
			}
			id, err := addFilter(engine, fmt.Sprintf("CCCare %s deny loopback:%d", req.Environment, dp), layerAleAuthConnectV4, fwpActionBlock, 12, []fwpmFilterCondition0{appCond, tcpCond, loopRemoteCond, portCond}, tag)
			if err != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
				return envBinding{}, err
			}
			filterIDs = append(filterIDs, id)
		}

		// 2. PERMIT 127.0.0.1:<guardPort> TCP (weight 10).
		guardPortCond := fwpmFilterCondition0{
			FieldKey:       condIpRemotePort,
			MatchType:      fwpMatchEqual,
			ConditionValue: fwpValue0{Type: fwpUint16, Value: uint64(req.GuardPort)},
		}
		id, err := addFilter(engine, fmt.Sprintf("CCCare %s allow Guard:%d", req.Environment, req.GuardPort), layerAleAuthConnectV4, fwpActionPermit, 10, []fwpmFilterCondition0{appCond, tcpCond, loopRemoteCond, guardPortCond}, tag)
		if err != nil {
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
			return envBinding{}, err
		}
		filterIDs = append(filterIDs, id)

		// 3. Optional PERMIT 127.0.0.1 TCP (weight 8) for local dev servers / OAuth callbacks.
		if req.AllowLoopbackTCP {
			id, err := addFilter(engine, fmt.Sprintf("CCCare %s allow loopback TCP", req.Environment), layerAleAuthConnectV4, fwpActionPermit, 8, []fwpmFilterCondition0{appCond, tcpCond, loopRemoteCond}, tag)
			if err != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
				return envBinding{}, err
			}
			filterIDs = append(filterIDs, id)
		}
		if req.AllowLoopbackListen {
			id, err := addFilter(engine, fmt.Sprintf("CCCare %s allow loopback listen", req.Environment), layerAleAuthListenV4, fwpActionPermit, 8, []fwpmFilterCondition0{appCond, tcpCond, loopLocalCond}, tag)
			if err != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
				return envBinding{}, err
			}
			filterIDs = append(filterIDs, id)
			id, err = addFilter(engine, fmt.Sprintf("CCCare %s allow loopback accept", req.Environment), layerAleAuthRecvAcceptV4, fwpActionPermit, 8, []fwpmFilterCondition0{appCond, tcpCond, loopRemoteCond}, tag)
			if err != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
				return envBinding{}, err
			}
			filterIDs = append(filterIDs, id)
		}

		// 4. Default BLOCK across all 6 IPv4/IPv6 ALE layers (weight 1): blocks all external TCP, UDP 53, QUIC 443, mDNS, LLMNR, IPv6.
		blockLayers := []struct {
			name  string
			layer guid
		}{
			{"block-connect-v4", layerAleAuthConnectV4},
			{"block-connect-v6", layerAleAuthConnectV6},
			{"block-accept-v4", layerAleAuthRecvAcceptV4},
			{"block-accept-v6", layerAleAuthRecvAcceptV6},
			{"block-listen-v4", layerAleAuthListenV4},
			{"block-listen-v6", layerAleAuthListenV6},
		}
		for _, bl := range blockLayers {
			id, err := addFilter(engine, fmt.Sprintf("CCCare %s %s", req.Environment, bl.name), bl.layer, fwpActionBlock, 1, []fwpmFilterCondition0{appCond}, tag)
			if err != nil {
				procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
				return envBinding{}, err
			}
			filterIDs = append(filterIDs, id)
		}

		procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&appIdPtr)))
	}

	r1, _, _ = procFwpmTransactionCommit0.Call(engine)
	if r1 != 0 {
		return envBinding{}, fmt.Errorf("FwpmTransactionCommit0 failed: 0x%x", r1)
	}
	committed = true

	saved := envBinding{
		Environment:         req.Environment,
		GuardPort:           req.GuardPort,
		DenyPorts:           req.DenyPorts,
		AllowLoopbackTCP:    req.AllowLoopbackTCP,
		AllowLoopbackListen: req.AllowLoopbackListen,
		Executables:         cleanExes,
		ExecutableHashes:    hashes,
		FilterIDs:           filterIDs,
		UpdatedAt:           time.Now().UTC().Format(time.RFC3339),
	}
	st.Bindings[req.Environment] = saved
	if err := saveStore(st); err != nil {
		return envBinding{}, err
	}
	return saved, nil
}

func unbindEnv(env string) error {
	storeMu.Lock()
	defer storeMu.Unlock()
	if !envNamePattern.MatchString(env) {
		return fmt.Errorf("invalid environment name")
	}
	st := loadStore()
	prev, ok := st.Bindings[env]
	if !ok {
		return nil
	}
	engine, err := openWfpEngine()
	if err != nil {
		return err
	}
	defer procFwpmEngineClose0.Call(engine)

	r1, _, _ := procFwpmTransactionBegin0.Call(engine, 0)
	if r1 != 0 {
		return fmt.Errorf("FwpmTransactionBegin0 failed: 0x%x", r1)
	}
	for _, fid := range prev.FilterIDs {
		procFwpmFilterDeleteById0.Call(engine, uintptr(fid))
	}
	r1, _, _ = procFwpmTransactionCommit0.Call(engine)
	if r1 != 0 {
		procFwpmTransactionAbort0.Call(engine)
		return fmt.Errorf("FwpmTransactionCommit0 failed: 0x%x", r1)
	}
	delete(st.Bindings, env)
	return saveStore(st)
}

func verifyEnv(env string) (map[string]any, error) {
	storeMu.Lock()
	defer storeMu.Unlock()
	st := loadStore()
	b, ok := st.Bindings[env]
	if !ok || len(b.FilterIDs) == 0 {
		return map[string]any{"verified": false, "reason": "no WFP filters registered for environment"}, nil
	}
	engine, err := openWfpEngine()
	if err != nil {
		return map[string]any{"verified": false, "reason": err.Error()}, nil
	}
	defer procFwpmEngineClose0.Call(engine)

	active := 0
	for _, fid := range b.FilterIDs {
		var ptr uintptr
		r1, _, _ := procFwpmFilterGetById0.Call(engine, uintptr(fid), uintptr(unsafe.Pointer(&ptr)))
		if r1 == 0 && ptr != 0 {
			active++
			procFwpmFreeMemory0.Call(uintptr(unsafe.Pointer(&ptr)))
		}
	}
	allPresent := active == len(b.FilterIDs)
	return map[string]any{
		"verified":        allPresent,
		"environment":     env,
		"expectedFilters": len(b.FilterIDs),
		"activeFilters":   active,
		"guardPort":       b.GuardPort,
		"executables":     b.Executables,
		"updatedAt":       b.UpdatedAt,
	}, nil
}

type serviceStatus struct {
	ServiceType             uint32
	CurrentState            uint32
	ControlsAccepted        uint32
	Win32ExitCode           uint32
	ServiceSpecificExitCode uint32
	CheckPoint              uint32
	WaitHint                uint32
}

func queryServiceState() (installed bool, running bool) {
	scm, _, _ := procOpenSCManagerW.Call(0, 0, scManagerConnect)
	if scm == 0 {
		return false, false
	}
	defer procCloseServiceHandle.Call(scm)
	svc, _, _ := procOpenServiceW.Call(scm, uintptr(unsafe.Pointer(utf16Ptr(serviceName))), serviceQueryStatus)
	if svc == 0 {
		return false, false
	}
	defer procCloseServiceHandle.Call(svc)
	var st serviceStatus
	r1, _, _ := procQueryServiceStatus.Call(svc, uintptr(unsafe.Pointer(&st)))
	if r1 == 0 {
		return true, false
	}
	return true, st.CurrentState == serviceRunning
}

func installService() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	binPath := fmt.Sprintf(`"%s" service`, exe)
	scm, _, e1 := procOpenSCManagerW.Call(0, 0, scManagerAllAccess)
	if scm == 0 {
		return fmt.Errorf("OpenSCManagerW failed (requires Administrator): %v", e1)
	}
	defer procCloseServiceHandle.Call(scm)

	svc, _, _ := procOpenServiceW.Call(scm, uintptr(unsafe.Pointer(utf16Ptr(serviceName))), serviceAllAccess)
	if svc == 0 {
		svc, _, e1 = procCreateServiceW.Call(
			scm,
			uintptr(unsafe.Pointer(utf16Ptr(serviceName))),
			uintptr(unsafe.Pointer(utf16Ptr(serviceDisplayName))),
			serviceAllAccess,
			serviceWin32OwnProc,
			serviceAutoStart,
			serviceErrorNormal,
			uintptr(unsafe.Pointer(utf16Ptr(binPath))),
			0, 0, 0, 0, 0,
		)
		if svc == 0 {
			return fmt.Errorf("CreateServiceW failed: %v", e1)
		}
	}
	defer procCloseServiceHandle.Call(svc)

	// Initialize WFP Provider & SubLayer right away.
	engine, err := openWfpEngine()
	if err != nil {
		return err
	}
	if err := ensureProviderAndSubLayer(engine); err != nil {
		procFwpmEngineClose0.Call(engine)
		return err
	}
	procFwpmEngineClose0.Call(engine)

	procStartServiceW.Call(svc, 0, 0)
	return nil
}

func uninstallService() error {
	// Clean all CC Care WFP filters, sublayer, and provider first.
	st := loadStore()
	if engine, err := openWfpEngine(); err == nil {
		if r1, _, _ := procFwpmTransactionBegin0.Call(engine, 0); r1 == 0 {
			for _, b := range st.Bindings {
				for _, fid := range b.FilterIDs {
					procFwpmFilterDeleteById0.Call(engine, uintptr(fid))
				}
			}
			procFwpmSubLayerDeleteByK0.Call(engine, uintptr(unsafe.Pointer(&ccCareSubLayerKey)))
			procFwpmProviderDeleteByK0.Call(engine, uintptr(unsafe.Pointer(&ccCareProviderKey)))
			procFwpmTransactionCommit0.Call(engine)
		}
		procFwpmEngineClose0.Call(engine)
	}
	_ = os.Remove(storePath())

	scm, _, e1 := procOpenSCManagerW.Call(0, 0, scManagerAllAccess)
	if scm == 0 {
		return fmt.Errorf("OpenSCManagerW failed (requires Administrator): %v", e1)
	}
	defer procCloseServiceHandle.Call(scm)

	svc, _, _ := procOpenServiceW.Call(scm, uintptr(unsafe.Pointer(utf16Ptr(serviceName))), serviceAllAccess)
	if svc == 0 {
		return nil
	}
	defer procCloseServiceHandle.Call(svc)
	var ss serviceStatus
	procControlService.Call(svc, serviceControlStop, uintptr(unsafe.Pointer(&ss)))
	time.Sleep(400 * time.Millisecond)
	r1, _, e1 := procDeleteService.Call(svc)
	if r1 == 0 {
		return fmt.Errorf("DeleteService failed: %v", e1)
	}
	return nil
}

type pipeRequest struct {
	Action  string     `json:"action"`
	Env     string     `json:"env,omitempty"`
	Binding envBinding `json:"binding,omitempty"`
}

func handlePipeRequest(req pipeRequest) map[string]any {
	switch req.Action {
	case "status":
		inst, run := queryServiceState()
		st := loadStore()
		return map[string]any{"ok": true, "installed": inst, "running": run, "environments": len(st.Bindings)}
	case "bind-env":
		saved, err := bindEnv(req.Binding)
		if err != nil {
			return map[string]any{"ok": false, "error": err.Error()}
		}
		return map[string]any{"ok": true, "binding": saved}
	case "unbind-env":
		if err := unbindEnv(req.Env); err != nil {
			return map[string]any{"ok": false, "error": err.Error()}
		}
		return map[string]any{"ok": true, "environment": req.Env}
	case "verify-env":
		res, err := verifyEnv(req.Env)
		if err != nil {
			return map[string]any{"ok": false, "error": err.Error()}
		}
		res["ok"] = true
		return res
	default:
		return map[string]any{"ok": false, "error": "unknown action"}
	}
}

func serveControlPipe(stopCh <-chan struct{}) {
	// DACL: SYSTEM (SY), Administrators (BA), Interactive Users (IU) only; PIPE_REJECT_REMOTE_CLIENTS blocks SMB/network access.
	type secAttrs struct {
		Length        uint32
		_             uint32
		SecurityDesc  uintptr
		InheritHandle uint32
		_             uint32
	}
	var sd uintptr
	var sdLen uint32
	sddl := utf16Ptr("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)")
	r1, _, _ := procConvertStringSDToSDW.Call(uintptr(unsafe.Pointer(sddl)), 1, uintptr(unsafe.Pointer(&sd)), uintptr(unsafe.Pointer(&sdLen)))
	if r1 != 0 {
		defer procLocalFree.Call(sd)
	}
	sa := secAttrs{Length: uint32(unsafe.Sizeof(secAttrs{})), SecurityDesc: sd}

	for {
		select {
		case <-stopCh:
			return
		default:
		}
		h, _, _ := procCreateNamedPipeW.Call(
			uintptr(unsafe.Pointer(utf16Ptr(controlPipeName))),
			pipeAccessDuplex,
			pipeTypeMessage|pipeReadModeMessage|pipeWait|pipeRejectRemoteClient,
			pipeUnlimitedInstances,
			16384,
			16384,
			5000,
			uintptr(unsafe.Pointer(&sa)),
		)
		if h == uintptr(syscall.InvalidHandle) {
			time.Sleep(500 * time.Millisecond)
			continue
		}
		conn, _, e1 := procConnectNamedPipe.Call(h, 0)
		if conn == 0 && e1 != syscall.Errno(errorPipeConnected) {
			syscall.CloseHandle(syscall.Handle(h))
			continue
		}
		go func(pipeHandle syscall.Handle) {
			defer func() {
				procDisconnectNamedPipe.Call(uintptr(pipeHandle))
				syscall.CloseHandle(pipeHandle)
			}()
			f := os.NewFile(uintptr(pipeHandle), controlPipeName)
			reader := bufio.NewReaderSize(f, 16384)
			line, err := reader.ReadBytes('\n')
			if err != nil && len(line) == 0 {
				return
			}
			var req pipeRequest
			var resp map[string]any
			if err := json.Unmarshal(line, &req); err != nil {
				resp = map[string]any{"ok": false, "error": "invalid json request"}
			} else {
				resp = handlePipeRequest(req)
			}
			out, _ := json.Marshal(resp)
			_, _ = f.Write(append(out, '\n'))
		}(syscall.Handle(h))
	}
}

// Send a single JSON request to the running CCCareNetGuard Named Pipe without requiring UAC.
func callPipe(req pipeRequest) (map[string]any, error) {
	f, err := os.OpenFile(controlPipeName, os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, _ := json.Marshal(req)
	if _, err := f.Write(append(data, '\n')); err != nil {
		return nil, err
	}
	reader := bufio.NewReader(f)
	line, err := reader.ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return nil, err
	}
	var resp map[string]any
	if err := json.Unmarshal(line, &resp); err != nil {
		return nil, err
	}
	return resp, nil
}

var (
	svcStopCh   = make(chan struct{})
	svcHandle   uintptr
	svcStopOnce sync.Once
)

func serviceCtrlHandler(ctrlCode uint32) uintptr {
	if ctrlCode == serviceControlStop || ctrlCode == 5 { // SERVICE_CONTROL_SHUTDOWN
		st := serviceStatus{ServiceType: serviceWin32OwnProc, CurrentState: serviceStopPending}
		procSetServiceStatus.Call(svcHandle, uintptr(unsafe.Pointer(&st)))
		svcStopOnce.Do(func() { close(svcStopCh) })
	}
	return 0
}

func serviceMain(_ uint32, _ **uint16) uintptr {
	h, _, _ := procRegisterServiceCtrlHandW.Call(
		uintptr(unsafe.Pointer(utf16Ptr(serviceName))),
		syscall.NewCallback(serviceCtrlHandler),
	)
	if h == 0 {
		return 0
	}
	svcHandle = h
	st := serviceStatus{
		ServiceType:      serviceWin32OwnProc,
		CurrentState:     serviceRunning,
		ControlsAccepted: serviceAcceptStop | serviceAcceptShutdown,
	}
	procSetServiceStatus.Call(svcHandle, uintptr(unsafe.Pointer(&st)))
	serveControlPipe(svcStopCh)
	st.CurrentState = serviceStopped
	procSetServiceStatus.Call(svcHandle, uintptr(unsafe.Pointer(&st)))
	return 0
}

func runAsService() error {
	type serviceTableEntry struct {
		ServiceName *uint16
		ServiceProc uintptr
	}
	table := [2]serviceTableEntry{
		{ServiceName: utf16Ptr(serviceName), ServiceProc: syscall.NewCallback(serviceMain)},
		{},
	}
	r1, _, e1 := procStartServiceCtrlDispW.Call(uintptr(unsafe.Pointer(&table[0])))
	if r1 == 0 {
		return fmt.Errorf("StartServiceCtrlDispatcherW failed: %v", e1)
	}
	return nil
}

// Keep net package referenced cleanly if extended later.
var _ = net.IPv4zero

type multiString []string

func (m *multiString) String() string     { return strings.Join(*m, ",") }
func (m *multiString) Set(v string) error { *m = append(*m, v); return nil }

func emit(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: cccare-wfp-service <install|uninstall|service|status|bind-env|unbind-env|verify-env>")
		os.Exit(2)
	}
	sub := os.Args[1]
	switch sub {
	case "service":
		if err := runAsService(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "install":
		if err := installService(); err != nil {
			emit(map[string]any{"ok": false, "error": err.Error()})
			os.Exit(1)
		}
		emit(map[string]any{"ok": true, "installed": true, "service": serviceName})
	case "uninstall":
		if err := uninstallService(); err != nil {
			emit(map[string]any{"ok": false, "error": err.Error()})
			os.Exit(1)
		}
		emit(map[string]any{"ok": true, "installed": false, "service": serviceName})
	case "status":
		inst, run := queryServiceState()
		st := loadStore()
		emit(map[string]any{
			"ok":           true,
			"service":      serviceName,
			"installed":    inst,
			"running":      run,
			"environments": len(st.Bindings),
		})
	case "bind-env":
		fs := flag.NewFlagSet("bind-env", flag.ExitOnError)
		env := fs.String("env", "", "environment name")
		guardPort := fs.Int("guard-port", 0, "guard port")
		allowLoopTCP := fs.Bool("allow-loopback-tcp", true, "allow loopback TCP")
		allowLoopListen := fs.Bool("allow-loopback-listen", true, "allow loopback listen")
		var exes, denyPorts multiString
		fs.Var(&exes, "exe", "absolute exe path (repeatable)")
		fs.Var(&denyPorts, "deny-port", "denied loopback port (repeatable)")
		_ = fs.Parse(os.Args[2:])
		dpInts := make([]int, 0, len(denyPorts))
		for _, s := range denyPorts {
			var p int
			if _, err := fmt.Sscanf(s, "%d", &p); err == nil && p > 0 {
				dpInts = append(dpInts, p)
			}
		}
		b := envBinding{
			Environment:         *env,
			GuardPort:           *guardPort,
			DenyPorts:           dpInts,
			AllowLoopbackTCP:    *allowLoopTCP,
			AllowLoopbackListen: *allowLoopListen,
			Executables:         exes,
		}
		// Prefer talking to running SYSTEM service over pipe (no UAC needed!).
		if resp, err := callPipe(pipeRequest{Action: "bind-env", Binding: b}); err == nil {
			emit(resp)
			if ok, _ := resp["ok"].(bool); !ok {
				os.Exit(1)
			}
			return
		}
		saved, err := bindEnv(b)
		if err != nil {
			emit(map[string]any{"ok": false, "error": err.Error()})
			os.Exit(1)
		}
		emit(map[string]any{"ok": true, "binding": saved})
	case "unbind-env":
		fs := flag.NewFlagSet("unbind-env", flag.ExitOnError)
		env := fs.String("env", "", "environment name")
		_ = fs.Parse(os.Args[2:])
		if resp, err := callPipe(pipeRequest{Action: "unbind-env", Env: *env}); err == nil {
			emit(resp)
			if ok, _ := resp["ok"].(bool); !ok {
				os.Exit(1)
			}
			return
		}
		if err := unbindEnv(*env); err != nil {
			emit(map[string]any{"ok": false, "error": err.Error()})
			os.Exit(1)
		}
		emit(map[string]any{"ok": true, "environment": *env})
	case "verify-env":
		fs := flag.NewFlagSet("verify-env", flag.ExitOnError)
		env := fs.String("env", "", "environment name")
		_ = fs.Parse(os.Args[2:])
		if resp, err := callPipe(pipeRequest{Action: "verify-env", Env: *env}); err == nil {
			emit(resp)
			return
		}
		res, err := verifyEnv(*env)
		if err != nil {
			emit(map[string]any{"ok": false, "verified": false, "error": err.Error()})
			os.Exit(1)
		}
		emit(res)
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n", sub)
		os.Exit(2)
	}
}
