// Command module-validate validates Craft module manifests using the Go
// runtime.
//
// The same manifest is validated by every runtime, so a manifest that
// passes here passes in the TypeScript, Python and Rust services too.
// Running all four is part of `make module validate`.
package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/craft/mono/apps/api-go/internal/module"
)

func main() {
	targets := os.Args[1:]
	if len(targets) == 0 {
		targets = []string{"modules"}
	}

	manifests, err := findManifests(targets)
	if err != nil {
		fmt.Fprintf(os.Stderr, "module-validate: %v\n", err)
		os.Exit(1)
	}

	if len(manifests) == 0 {
		fmt.Println("No module manifests found.")
		return
	}

	failures := 0
	for _, path := range manifests {
		manifest, err := module.LoadManifest(path)
		if err != nil {
			failures++
			fmt.Printf("  FAIL  %s\n", path)
			printIssues(err)
			continue
		}
		fmt.Printf("  ok    %s (%s)\n", path, manifest.ID)
	}

	fmt.Println()
	if failures == 0 {
		fmt.Printf("%d manifest(s) valid.\n", len(manifests))
		return
	}
	fmt.Printf("%d of %d manifest(s) invalid.\n", failures, len(manifests))
	os.Exit(1)
}

// printIssues renders a validation failure with one line per issue.
//
// The rule identifier is printed in brackets so the parity check can
// compare it against the other runtimes.
func printIssues(err error) {
	var manifest *module.ManifestError
	if !errors.As(err, &manifest) {
		fmt.Printf("        %v\n", err)
		return
	}

	fmt.Println("        manifest validation failed:")
	for _, issue := range manifest.Issues {
		path := issue.Path
		if path == "" {
			path = "(root)"
		}
		fmt.Printf("  - %s: %s [%s]\n", path, issue.Message, issue.Rule)
	}
}

// findManifests collects every manifest file under the given targets.
func findManifests(targets []string) ([]string, error) {
	var found []string

	for _, target := range targets {
		info, err := os.Stat(target)
		if err != nil {
			// A missing directory simply means there are no modules yet.
			fmt.Printf("  --   %s: path does not exist, skipping\n", target)
			continue
		}

		if !info.IsDir() {
			found = append(found, target)
			continue
		}

		err = filepath.Walk(target, func(path string, entry os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				switch entry.Name() {
				case "node_modules", ".git", "target", ".venv":
					return filepath.SkipDir
				}
				return nil
			}
			name := entry.Name()
			if name == "manifest.yaml" || name == "manifest.yml" {
				found = append(found, path)
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
	}

	sort.Strings(found)
	return found, nil
}
