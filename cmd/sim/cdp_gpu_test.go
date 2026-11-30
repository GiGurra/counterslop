package main

import (
	"slices"
	"testing"
)

// -gpu: swiftshader (CI's) pins software ANGLE and WebGPU; hw asks for Vulkan
// and never names SwiftShader; a hw run that gets a software adapter fails.
func TestGPUFlags(t *testing.T) {
	sw, hw := gpuFlags("swiftshader", true), gpuFlags("hw", true)
	if !slices.Contains(sw, "--use-angle=swiftshader") || !slices.Contains(sw, "--use-webgpu-adapter=swiftshader") {
		t.Fatalf("swiftshader flags: %v", sw)
	}
	if !slices.Contains(hw, "--use-angle=vulkan") || !slices.Contains(hw, "--enable-unsafe-webgpu") {
		t.Fatalf("hw flags: %v", hw)
	}
	for _, f := range hw {
		if softwareGPU.MatchString(f) {
			t.Fatalf("hw flag names software: %s", f)
		}
	}
	if slices.Contains(gpuFlags("hw", false), "--enable-unsafe-webgpu") {
		t.Fatal("WebGL scenarios get WebGPU flags")
	}
	for _, c := range []struct {
		mode, gpu string
		fail      bool
	}{
		{"hw", "ANGLE (AMD, Vulkan 1.4.335 (AMD Radeon Graphics (RADV RENOIR)), radv)", false},
		{"hw", "WebGPU amd gcn-5 ", false},
		{"hw", "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)", true},
		{"hw", "WebGPU google swiftshader", true},
		{"hw", "llvmpipe (LLVM 17.0.6, 256 bits)", true},
		{"hw", "", true},
		{"swiftshader", "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)", false},
	} {
		_, err := checkGPU(c.mode, gpuInfo{Renderer: "webgl", GPU: c.gpu})
		if (err != nil) != c.fail {
			t.Errorf("checkGPU(%s, %q): err %v, want fail %v", c.mode, c.gpu, err, c.fail)
		}
	}
}
