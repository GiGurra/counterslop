// Command readmeshots copies the README's screenshots out of a cmd/sim run into docs/screenshots:
// each <scenario>/NN-<name>-<client>.png of the readme-shots scenarios becomes <name>.jpg (JPEG:
// a 1280x720 frame of the game is 0.5-0.8 MB as PNG, ~0.1-0.2 MB here, and git keeps every version).
//
//	go run ./cmd/readmeshots -in out/readme -out docs/screenshots   (make readme-shots)
package main

import (
	"flag"
	"fmt"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
	"sort"
)

// NN-<name>-<client>.png: the snapshot's name, cmd/sim's numbering and client stripped.
var shotName = regexp.MustCompile(`^\d+-(.+)-[a-z]+\.png$`)

// Name returns the screenshot's name for a cmd/sim snapshot file, or "" when it is not one.
func Name(file string) string {
	m := shotName.FindStringSubmatch(filepath.Base(file))
	if m == nil {
		return ""
	}
	return m[1]
}

func main() {
	in := flag.String("in", "out/readme", "cmd/sim's -out directory")
	out := flag.String("out", "docs/screenshots", "where the JPEGs go")
	quality := flag.Int("quality", 88, "JPEG quality")
	flag.Parse()
	files, _ := filepath.Glob(filepath.Join(*in, "readme-shots*", "*.png"))
	sort.Strings(files)
	if len(files) == 0 {
		fail(fmt.Errorf("no snapshots in %s/readme-shots*/ (make readme-shots runs them)", *in))
	}
	if err := os.MkdirAll(*out, 0o755); err != nil {
		fail(err)
	}
	total := 0
	for _, f := range files {
		name := Name(f)
		if name == "" {
			continue
		}
		n, err := convert(f, filepath.Join(*out, name+".jpg"), *quality)
		if err != nil {
			fail(err)
		}
		total += n
		fmt.Printf("%-14s %4d KB\n", name, n/1024)
	}
	fmt.Printf("%-14s %4d KB\n", "total", total/1024)
}

func convert(src, dst string, quality int) (int, error) {
	f, err := os.Open(src)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		return 0, fmt.Errorf("%s: %w", src, err)
	}
	o, err := os.Create(dst)
	if err != nil {
		return 0, err
	}
	if err := jpeg.Encode(o, img, &jpeg.Options{Quality: quality}); err != nil {
		o.Close()
		return 0, err
	}
	if err := o.Close(); err != nil {
		return 0, err
	}
	st, err := os.Stat(dst)
	if err != nil {
		return 0, err
	}
	return int(st.Size()), nil
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "readmeshots:", err)
	os.Exit(1)
}
