package main

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

// profileRun is one __cs.profile() result (web/game/testapi.js): a frame-time
// breakdown of n drawn frames on one map (engine/prof.js, docs/profiling.md).
type profileRun struct {
	Map     string   `json:"map"`
	Label   string   `json:"label"`
	Frames  int      `json:"frames"`
	GPU     string   `json:"gpu"`
	Res     string   `json:"res"`
	FrameMs float64  `json:"frameMs"`
	Live    bool     `json:"live"`
	CPUMs   float64  `json:"cpuMs"`
	GPUMs   *float64 `json:"gpuMs"`
	Verdict string   `json:"verdict"`
	Rows    []struct {
		Path  string   `json:"path"`
		Mean  float64  `json:"mean"`
		Self  float64  `json:"self"`
		P95   float64  `json:"p95"`
		Max   float64  `json:"max"`
		Calls float64  `json:"calls"`
		GPU   *float64 `json:"gpu"`
	} `json:"rows"`
}

// writeProfiles: the profiles a scenario's clients took (perf-profile), as
// profile.md next to its snapshots, in the log and, under GitHub Actions, in
// the job summary.
func writeProfiles(name, out string, clients []string, pages map[string]*page, lg *log.Logger) {
	var md strings.Builder
	for _, c := range clients {
		var raw string
		if pages[c] == nil || pages[c].eval("JSON.stringify(__cs.state().prof.log || [])", &raw) != nil {
			continue
		}
		var runs []profileRun
		if json.Unmarshal([]byte(raw), &runs) != nil {
			continue
		}
		for _, r := range runs {
			md.WriteString(profileMarkdown(name, c, r))
		}
	}
	if md.Len() == 0 {
		return
	}
	_ = os.WriteFile(filepath.Join(out, "profile.md"), []byte(md.String()), 0o644)
	lg.Printf("   profile.md:\n%s", md.String())
	if f := os.Getenv("GITHUB_STEP_SUMMARY"); f != "" {
		if fh, err := os.OpenFile(f, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o644); err == nil {
			fh.WriteString(md.String())
			fh.Close()
		}
	}
}

// profileMarkdown: one profile as a table, the sections indented by depth.
func profileMarkdown(scenario, client string, r profileRun) string {
	var b strings.Builder
	ms := func(v *float64) string {
		if v == nil {
			return "n/a"
		}
		return fmt.Sprintf("%.2f", *v)
	}
	title := r.Map
	if r.Label != "" {
		title += " (" + r.Label + ")"
	}
	fmt.Fprintf(&b, "### Frame profile: %s (%s, %s)\n\n", title, scenario, client)
	between := "frame" // live: the presented frame interval; benched: the wall between frames, the sync and idle included (the verdict has the frame's work; tk_a87ce602)
	if !r.Live {
		between = "between frames (sync, idle)"
	}
	fmt.Fprintf(&b, "%d frames · %s %.2f ms · cpu %.2f ms · gpu %s ms · %s · %s\n\n**%s**\n\n", r.Frames, between, r.FrameMs, r.CPUMs, ms(r.GPUMs), r.GPU, r.Res, r.Verdict)
	b.WriteString("| section | cpu mean | self | p95 | max | calls/frame | gpu mean |\n|---|---:|---:|---:|---:|---:|---:|\n")
	for _, row := range r.Rows {
		depth := strings.Count(row.Path, "/")
		name := row.Path[strings.LastIndex(row.Path, "/")+1:]
		fmt.Fprintf(&b, "| %s%s | %.2f | %.2f | %.2f | %.2f | %.2f | %s |\n", strings.Repeat("&nbsp;&nbsp;", depth), name, row.Mean, row.Self, row.P95, row.Max, row.Calls, ms(row.GPU))
	}
	b.WriteString("\n")
	return b.String()
}

// heapNode is a node of V8's sampling heap profile (HeapProfiler.stopSampling).
type heapNode struct {
	CallFrame struct {
		FunctionName string `json:"functionName"`
		URL          string `json:"url"`
		LineNumber   int    `json:"lineNumber"`
	} `json:"callFrame"`
	SelfSize float64    `json:"selfSize"`
	Children []heapNode `json:"children"`
}

// heapProfile starts ("start") or stops ("stop") V8's sampling heap profiler
// on the page; stop writes the profile's summary to path (heapSummary).
func (p *page) heapProfile(op, path string) error {
	switch op {
	case "start":
		if err := p.b.call(p.session, "HeapProfiler.enable", map[string]any{}, nil); err != nil {
			return err
		}
		return p.b.call(p.session, "HeapProfiler.startSampling", map[string]any{"samplingInterval": 1024, "includeObjectsCollectedByMajorGC": true, "includeObjectsCollectedByMinorGC": true}, nil)
	case "stop":
		var r struct {
			Profile struct {
				Head heapNode `json:"head"`
			} `json:"profile"`
		}
		if err := p.b.call(p.session, "HeapProfiler.stopSampling", map[string]any{}, &r); err != nil {
			return err
		}
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		return os.WriteFile(path, []byte(heapSummary(&r.Profile.Head)), 0o644)
	}
	return fmt.Errorf("heapProfile %q: start or stop", op)
}

// cpuProfile starts ("start") or stops ("stop") V8's sampling CPU profiler on
// the page; stop writes the raw profile (a .cpuprofile) to path.
func (p *page) cpuProfile(op, path string) error {
	switch op {
	case "start":
		if err := p.b.call(p.session, "Profiler.enable", map[string]any{}, nil); err != nil {
			return err
		}
		if err := p.b.call(p.session, "Profiler.setSamplingInterval", map[string]any{"interval": 100}, nil); err != nil {
			return err
		}
		return p.b.call(p.session, "Profiler.start", map[string]any{}, nil)
	case "stop":
		var r struct {
			Profile json.RawMessage `json:"profile"`
		}
		if err := p.b.call(p.session, "Profiler.stop", map[string]any{}, &r); err != nil {
			return err
		}
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		return os.WriteFile(path, r.Profile, 0o644)
	}
	return fmt.Errorf("cpuProfile %q: start or stop", op)
}

// heapSummary: the profile's total, its top functions by the bytes they
// allocated themselves, and its top call paths (each allocating frame with
// its three callers).
func heapSummary(head *heapNode) string {
	frame := func(n *heapNode) string {
		f := n.CallFrame.FunctionName
		if f == "" {
			f = "(anon)"
		}
		u := n.CallFrame.URL
		if i := strings.LastIndex(u, "/"); i >= 0 {
			u = u[i+1:]
		}
		return fmt.Sprintf("%s %s:%d", f, u, n.CallFrame.LineNumber+1)
	}
	self, paths := map[string]float64{}, map[string]float64{}
	total := 0.0
	var walk func(n *heapNode, stack []string)
	walk = func(n *heapNode, stack []string) {
		stack = append(stack, frame(n))
		if n.SelfSize > 0 {
			total += n.SelfSize
			self[stack[len(stack)-1]] += n.SelfSize
			k := max(0, len(stack)-4)
			path := append([]string(nil), stack[k:]...)
			slices.Reverse(path)
			paths[strings.Join(path, " < ")] += n.SelfSize
		}
		for i := range n.Children {
			walk(&n.Children[i], stack)
		}
	}
	walk(head, nil)
	top := func(m map[string]float64, n int) string {
		ks := make([]string, 0, len(m))
		for k := range m {
			ks = append(ks, k)
		}
		sort.Slice(ks, func(a, b int) bool { return m[ks[a]] > m[ks[b]] })
		var b strings.Builder
		for i, k := range ks {
			if i == n {
				break
			}
			fmt.Fprintf(&b, "%9.1f KB %5.1f%%  %s\n", m[k]/1024, 100*m[k]/math.Max(total, 1), k)
		}
		return b.String()
	}
	return fmt.Sprintf("allocated: %.1f MB\n\nby function (self):\n%s\nby path (allocating frame < callers):\n%s", total/1048576, top(self, 60), top(paths, 60))
}
