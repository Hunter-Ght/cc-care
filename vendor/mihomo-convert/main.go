// cccare-convert: converts share links with Mihomo's own common/convert so
// link parsing matches the bundled core. GPL-3.0, distributed separately from
// the MIT runtime together with this source and the pinned Mihomo source.
//
// Input (stdin): a JSON array of strings, one share link per element.
// Output (stdout): a JSON array of the same length, each element either
// {"ok":true,"proxy":{...}} or {"ok":false}.
//
// The helper never touches the network or files. Links carry credentials, so
// nothing derived from the input is ever written to stderr, and Mihomo's own
// logger (which prints whole links on errors) is silenced and discarded.
package main

import (
	"encoding/json"
	"io"
	"os"
	"strings"

	"github.com/metacubex/mihomo/common/convert"
	mlog "github.com/metacubex/mihomo/log"
	"github.com/sirupsen/logrus"
)

const (
	maxLinks = 512
	maxBytes = 4 << 20
)

type result struct {
	OK    bool           `json:"ok"`
	Proxy map[string]any `json:"proxy,omitempty"`
}

func fail(code int, message string) {
	// Fixed messages only: never echo input.
	os.Stderr.WriteString(message + "\n")
	os.Exit(code)
}

// One link per call, so a failed line keeps its position instead of being
// dropped from the list.
func convertOne(line string) (r result) {
	defer func() {
		if recover() != nil {
			r = result{OK: false}
		}
	}()
	if strings.ContainsAny(line, "\r\n") || !strings.Contains(line, "://") {
		return result{OK: false}
	}
	proxies, err := convert.ConvertsV2Ray([]byte(line))
	if err != nil || len(proxies) != 1 {
		return result{OK: false}
	}
	return result{OK: true, Proxy: proxies[0]}
}

func main() {
	mlog.SetLevel(mlog.SILENT)
	logrus.SetOutput(io.Discard)

	data, err := io.ReadAll(io.LimitReader(os.Stdin, maxBytes+1))
	if err != nil {
		fail(2, "cccare-convert: cannot read input")
	}
	if len(data) > maxBytes {
		fail(3, "cccare-convert: input exceeds 4 MB")
	}
	var links []string
	if err := json.Unmarshal(data, &links); err != nil {
		fail(4, "cccare-convert: input must be a JSON array of strings")
	}
	if len(links) > maxLinks {
		fail(5, "cccare-convert: more than 512 links")
	}
	out := make([]result, len(links))
	for i, line := range links {
		out[i] = convertOne(line)
	}
	encoded, err := json.Marshal(out)
	if err != nil {
		fail(6, "cccare-convert: cannot encode output")
	}
	os.Stdout.Write(encoded)
}
