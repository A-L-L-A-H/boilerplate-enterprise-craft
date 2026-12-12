package module

import (
	"fmt"

	"gopkg.in/yaml.v3"
)

// ManifestError is returned when a manifest fails validation.
//
// The issues are kept on the error so callers can report each one
// individually, with its rule identifier.
type ManifestError struct {
	Issues []Issue
}

// Error renders the issues as a readable report.
func (e *ManifestError) Error() string {
	return fmt.Sprintf("manifest validation failed:\n%s", FormatIssues(e.Issues))
}

// ParseManifest parses and validates a YAML manifest.
func ParseManifest(source []byte) (Manifest, error) {
	var manifest Manifest

	if err := yaml.Unmarshal(source, &manifest); err != nil {
		return Manifest{}, fmt.Errorf("manifest is not valid YAML: %w", err)
	}

	if issues := manifest.Validate(); len(issues) > 0 {
		return Manifest{}, &ManifestError{Issues: issues}
	}

	return manifest, nil
}
