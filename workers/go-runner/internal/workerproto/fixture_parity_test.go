package workerproto

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"testing"
)

func fixtureParityRootDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", ".."))
	if _, err := os.Stat(filepath.Join(root, "packages", "contracts", "fixture-parity-v1.json")); err != nil {
		t.Fatalf("fixture parity lock missing under %s: %v", root, err)
	}
	return root
}

func fixtureParitySHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestSharedContractFixtureParityLock(t *testing.T) {
	root := fixtureParityRootDir(t)
	raw, err := os.ReadFile(filepath.Join(root, "packages", "contracts", "fixture-parity-v1.json"))
	if err != nil {
		t.Fatalf("read fixture parity lock: %v", err)
	}
	var lock struct {
		SchemaVersion   int    `json:"schemaVersion"`
		ContractVersion int    `json:"contractVersion"`
		Algorithm       string `json:"algorithm"`
		Bundles         map[string]struct {
			Dir    string   `json:"dir"`
			Files  []string `json:"files"`
			SHA256 string   `json:"sha256"`
		} `json:"bundles"`
		CombinedSHA256 string `json:"combinedSha256"`
	}
	if err := json.Unmarshal(raw, &lock); err != nil {
		t.Fatalf("parse fixture parity lock: %v", err)
	}
	if lock.SchemaVersion != 1 || lock.ContractVersion != 1 || lock.Algorithm != "sha256-lf-normalized-file-lines-v1" {
		t.Fatalf("unexpected lock header: schema=%d contract=%d algorithm=%q", lock.SchemaVersion, lock.ContractVersion, lock.Algorithm)
	}
	schemaRaw, err := os.ReadFile(filepath.Join(root, "packages", "contracts", "schema", "protocol-v1.schema.json"))
	if err != nil {
		t.Fatalf("read protocol schema: %v", err)
	}
	var schema struct {
		Properties struct {
			ContractVersion struct {
				Const int `json:"const"`
			} `json:"contractVersion"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(schemaRaw, &schema); err != nil {
		t.Fatalf("parse protocol schema: %v", err)
	}
	if schema.Properties.ContractVersion.Const != lock.ContractVersion {
		t.Fatalf("contractVersion lock=%d schema=%d", lock.ContractVersion, schema.Properties.ContractVersion.Const)
	}

	names := make([]string, 0, len(lock.Bundles))
	for name := range lock.Bundles {
		names = append(names, name)
	}
	sort.Strings(names)
	if strings.Join(names, ",") != "compat,judging,mobile-v1" {
		t.Fatalf("unexpected bundle names: %v", names)
	}

	combined := sha256.New()
	for _, name := range names {
		bundle := lock.Bundles[name]
		dir := filepath.Join(root, filepath.FromSlash(bundle.Dir))
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatalf("read bundle dir %s: %v", name, err)
		}
		actual := make([]string, 0)
		for _, entry := range entries {
			if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
				actual = append(actual, entry.Name())
			}
		}
		sort.Strings(actual)
		expected := append([]string(nil), bundle.Files...)
		sort.Strings(expected)
		if strings.Join(actual, ",") != strings.Join(expected, ",") {
			t.Fatalf("%s fixture files mismatch: actual=%v expected=%v", name, actual, expected)
		}
		hasher := sha256.New()
		for _, file := range expected {
			fileRaw, err := os.ReadFile(filepath.Join(dir, file))
			if err != nil {
				t.Fatalf("read fixture %s/%s: %v", name, file, err)
			}
			normalized := strings.ReplaceAll(string(fileRaw), "\r\n", "\n")
			fmt.Fprintf(hasher, "%s\n%s\n", file, fixtureParitySHA256Hex([]byte(normalized)))
		}
		got := hex.EncodeToString(hasher.Sum(nil))
		if got != bundle.SHA256 {
			t.Fatalf("%s bundle sha256=%s want=%s", name, got, bundle.SHA256)
		}
		fmt.Fprintf(combined, "%s\n%s\n", name, got)
	}
	fmt.Fprintf(combined, "contractVersion=%d\n", lock.ContractVersion)
	if got := hex.EncodeToString(combined.Sum(nil)); got != lock.CombinedSHA256 {
		t.Fatalf("combinedSha256=%s want=%s", got, lock.CombinedSHA256)
	}

	mobileRaw, err := os.ReadFile(filepath.Join(root, "packages", "contracts", "fixtures", "mobile-v1", "manifest.json"))
	if err != nil {
		t.Fatalf("read mobile-v1 manifest: %v", err)
	}
	var manifest struct {
		Files []struct {
			File   string `json:"file"`
			SHA256 string `json:"sha256"`
		} `json:"files"`
	}
	if err := json.Unmarshal(mobileRaw, &manifest); err != nil {
		t.Fatalf("parse mobile-v1 manifest: %v", err)
	}
	if len(manifest.Files) != 7 {
		t.Fatalf("mobile-v1 manifest files=%d want=7", len(manifest.Files))
	}
	for _, entry := range manifest.Files {
		fileRaw, err := os.ReadFile(filepath.Join(root, "packages", "contracts", "fixtures", "mobile-v1", entry.File))
		if err != nil {
			t.Fatalf("read mobile-v1 fixture %s: %v", entry.File, err)
		}
		normalized := strings.ReplaceAll(string(fileRaw), "\r\n", "\n")
		if got := fixtureParitySHA256Hex([]byte(normalized)); got != entry.SHA256 {
			t.Fatalf("mobile-v1 manifest digest %s=%s want=%s", entry.File, got, entry.SHA256)
		}
	}
}
