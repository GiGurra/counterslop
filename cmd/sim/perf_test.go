package main

import (
	"encoding/json"
	"testing"
)

// The short profile caps every bench/profile call's frames and a profile's
// expected frame count with them, and drops their warm-up; nothing else changes.
func TestShortProfile(t *testing.T) {
	var sc Scenario
	if err := json.Unmarshal([]byte(`{"steps":[
		{"client":"alice","call":"bench","args":[15,{"lights":false}]},
		{"client":"alice","call":"bench","args":[2]},
		{"client":"alice","call":"profile"},
		{"client":"alice","call":"profile","args":[30,{"label":"x"}]},
		{"client":"alice","call":"profile","args":[40,{"storm":{"cars":8}}]},
		{"client":"alice","call":"expectState","args":[{"prof.log.0.frames":30,"prof.log.1.frames":2,"prof.log.2.frames":40,"bench.length":16,"prof.log.0.storm.dynLights":[">",3]}]},
		{"client":"alice","call":"flashBench","args":[8]},
		{"client":"alice","call":"flashBench","args":[3,2,"linter"]},
		{"client":"alice","call":"sprayLoad","args":[8,{"shooters":4}]},
		{"wait":400}]}`), &sc); err != nil {
		t.Fatal(err)
	}
	shortProfile(&sc, 4)
	got, _ := json.Marshal(sc.Steps)
	want := `[{"client":"alice","call":"bench","args":[4,{"lights":false,"warm":0}]},{"client":"alice","call":"bench","args":[2,{"warm":0}]},{"client":"alice","call":"profile","args":[4,{"warm":0}]},{"client":"alice","call":"profile","args":[4,{"label":"x","warm":0}]},{"client":"alice","call":"profile","args":[28,{"storm":{"cars":8},"warm":0}]},{"client":"alice","call":"expectState","args":[{"bench.length":16,"prof.log.0.frames":4,"prof.log.0.storm.dynLights":["\u003e",3],"prof.log.1.frames":2,"prof.log.2.frames":28}]},{"client":"alice","call":"flashBench","args":[8,1,"prompt",1]},{"client":"alice","call":"flashBench","args":[3,1,"linter",1]},{"client":"alice","call":"sprayLoad","args":[4,{"shooters":4}]},{"wait":400}]`
	if string(got) != want {
		t.Fatalf("short profile:\n got %s\nwant %s", got, want)
	}
}
