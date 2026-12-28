package main

import (
	"strconv"
	"testing"
	"time"
)

// A full pack has to be drawn well inside the time a download may take.
func TestPackOfCertificates(t *testing.T) {
	back, _ := art.ReadFile("art/participation.jpg")
	d := design{background: back, fields: []field{{Field: "name", X: 50, Y: 50, W: 60, Size: 8, Font: "playfair", Color: "#141a26", Align: "center"}, {Field: "team", X: 50, Y: 65, W: 60, Size: 4, Font: "montserrat", Color: "#141a26", Align: "center"}}}
	var people []map[string]any
	for i := range packSize {
		people = append(people, map[string]any{"name": "Person Number " + strconv.Itoa(i), "team": "TEAM"})
	}
	start := time.Now()
	merged, err := drawCertificates(d, people)
	if err != nil {
		t.Fatal(err)
	}
	together := time.Since(start)
	start = time.Now()
	one, err := drawCertificates(d, people[:1])
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d pages: %d KB in %v; one: %d KB in %v", packSize, len(merged)>>10, together, len(one)>>10, time.Since(start))
	if len(merged) > 2*len(one)+len(people)*4096 {
		t.Error("the background or fonts are stored more than once")
	}
}
