package main

import "testing"

func TestName(t *testing.T) {
	for in, want := range map[string]string{
		"out/readme/readme-shots/02-firefight-alice.png": "firefight",
		"08-stunt-race-alice.png":                        "stunt-race",
		"readme-shots-phone/01-phone-alice.png":          "phone",
		"fail-alice.png":                                 "",
		"02-firefight-alice.json":                        "",
	} {
		if got := Name(in); got != want {
			t.Errorf("Name(%q) = %q, want %q", in, got, want)
		}
	}
}
