package workerbridge

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
	"codenavi.dev/workers/go-runner/internal/workerproto"
)

type CleanupInspection struct {
	AttemptID                 string
	WorkspaceExists           bool
	WorkspaceEntryCount       int
	WorkspaceRootLeftoverDirs int
	IndependentConfirmed      bool
}

// VerifyCleanupIndependently checks the filesystem outside the lifecycle
// runner: the attempt workspace must be removed (or empty) and no attempt-<id>
// directory may remain in the workspace root.
func VerifyCleanupIndependently(workspaceRoot, attemptID string) (CleanupInspection, error) {
	ws, err := sandbox.SafeWorkspaceDir(workspaceRoot, attemptID)
	if err != nil {
		return CleanupInspection{}, err
	}
	out := CleanupInspection{AttemptID: attemptID}
	info, statErr := os.Stat(ws)
	if statErr == nil {
		out.WorkspaceExists = true
		if info.IsDir() {
			entries, rdErr := os.ReadDir(ws)
			if rdErr != nil {
				return out, rdErr
			}
			out.WorkspaceEntryCount = len(entries)
		} else {
			out.WorkspaceEntryCount = 1
		}
	} else if !os.IsNotExist(statErr) {
		return out, statErr
	}
	entries, rdErr := os.ReadDir(workspaceRoot)
	if rdErr == nil {
		prefix := "attempt-" + attemptID
		for _, entry := range entries {
			if entry.Name() == prefix {
				out.WorkspaceRootLeftoverDirs++
			}
		}
	} else if !os.IsNotExist(rdErr) {
		return out, rdErr
	}
	out.IndependentConfirmed = (statErr != nil || out.WorkspaceEntryCount == 0) && out.WorkspaceRootLeftoverDirs == 0
	return out, nil
}

// HostToolchain holds resolved host executables used to translate approved argv.
type HostToolchain struct {
	GPP    string
	Python string
	Node   string
}

// DetectHostToolchain resolves the real host compilers/interpreters.
func DetectHostToolchain() (*HostToolchain, error) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing g++: %w", err)
	}
	python, err := lookupFirst("python", "python3")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing python: %w", err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing node: %w", err)
	}
	return &HostToolchain{GPP: gpp, Python: python, Node: node}, nil
}

func lookupFirst(names ...string) (string, error) {
	for _, name := range names {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("none of the candidate executables exist on PATH")
}

// NewApprovedLocalSandbox maps approved profile argv to real host executables.
// Only the fixed approved argv heads are translated; learner source never enters
// argv. Python gets -B so no bytecode file is written (0 .pyc).
func NewApprovedLocalSandbox(tc *HostToolchain) *sandbox.LocalSandbox {
	return &sandbox.LocalSandbox{
		CommandFn: func(approvedArgv []string, workspace string) []string {
			if tc == nil || len(approvedArgv) == 0 {
				return nil
			}
			switch approvedArgv[0] {
			case "python3":
				out := make([]string, 0, len(approvedArgv)+1)
				out = append(out, tc.Python, "-B")
				out = append(out, approvedArgv[1:]...)
				return out
			case "node":
				out := make([]string, 0, len(approvedArgv))
				out = append(out, tc.Node)
				out = append(out, approvedArgv[1:]...)
				return out
			case "g++":
				out := make([]string, 0, len(approvedArgv))
				out = append(out, tc.GPP)
				out = append(out, approvedArgv[1:]...)
				return out
			case "./main":
				if _, err := os.Stat(filepath.Join(workspace, "main.exe")); err == nil {
					return []string{"./main.exe"}
				}
				return []string{"./main"}
			default:
				return nil
			}
		},
	}
}

// HostToolchainTranslations returns the deterministic host argv translation
// labels used by the audit evidence.
func HostToolchainTranslations() []string {
	return []string{
		"cppCompile: g++ -std=c++17 -O2 main.cpp -o main",
		"cppRun: ./main (./main.exe on Windows when MinGW emits .exe)",
		"javascriptRun: node main.js",
		"pythonRun: python -B -I main.py",
	}
}

// Broker routes used by the HTTP client.
const (
	RouteRegister  = "/worker-lifecycle/v1/register"
	RouteHeartbeat = "/worker-lifecycle/v1/heartbeat"
	RouteClaim     = "/worker-lifecycle/v1/claim"
	RouteRenew     = "/worker-lifecycle/v1/renew"
	RouteResult    = "/worker-lifecycle/v1/result"
)

// SignWorkerToken signs a worker-lifecycle-v1 service token for one profile.
func SignWorkerToken(secret []byte, workerID, profile string, now time.Time) (string, error) {
	return contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID:         workerID,
		ProfileAllowlist: []string{profile},
		IssuedAtUnix:     now.Unix(),
		ExpiresAtUnix:    now.Unix() + BridgeServiceTokenTTLMs/1000,
	}, secret)
}

// BrokerClient sends real HTTP requests to the worker-lifecycle-v1 broker.
type BrokerClient struct {
	BaseURL string
	HTTP    *http.Client
	TokenFn func(workerID, profile string) (string, error)
}

// NewBrokerClient creates a broker HTTP client.
func NewBrokerClient(baseURL string, hc *http.Client, tokenFn func(workerID, profile string) (string, error)) *BrokerClient {
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	return &BrokerClient{BaseURL: baseURL, HTTP: hc, TokenFn: tokenFn}
}

func baseRequest(workerID, profile string) workerproto.BaseRequest {
	return workerproto.BaseRequest{
		SchemaVersion: workerproto.SchemaVersion,
		WorkerID:      workerID,
		Profile:       profile,
	}
}

func parseBrokerErrorCode(body []byte) string {
	var er workerproto.ErrorResponse
	if err := json.Unmarshal(body, &er); err != nil {
		return ""
	}
	return er.Code
}

func (c *BrokerClient) post(route, workerID, profile string, payload any) (int, string, []byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return 0, "", nil, err
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+route, bytes.NewReader(raw))
	if err != nil {
		return 0, "", nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.TokenFn != nil {
		token, terr := c.TokenFn(workerID, profile)
		if terr != nil {
			return 0, "", nil, terr
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, "", nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, "", nil, err
	}
	if resp.StatusCode == http.StatusOK {
		return resp.StatusCode, contract.CodeOK, body, nil
	}
	return resp.StatusCode, parseBrokerErrorCode(body), body, nil
}

// Register performs POST register.
func (c *BrokerClient) Register(workerID, profile string, slots int) (int, string, workerproto.RegisterResponse, error) {
	var out workerproto.RegisterResponse
	st, code, body, err := c.post(RouteRegister, workerID, profile, workerproto.RegisterRequest{
		BaseRequest: baseRequest(workerID, profile),
		Slots:       slots,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Claim performs POST claim.
func (c *BrokerClient) Claim(workerID, profile string, maxJobs int) (int, string, workerproto.ClaimResponse, error) {
	var out workerproto.ClaimResponse
	st, code, body, err := c.post(RouteClaim, workerID, profile, workerproto.ClaimRequest{
		BaseRequest: baseRequest(workerID, profile),
		MaxJobs:     maxJobs,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Heartbeat performs POST heartbeat with active leases.
func (c *BrokerClient) Heartbeat(workerID, profile string, leases []workerproto.LeaseRef) (int, string, workerproto.HeartbeatResponse, error) {
	var out workerproto.HeartbeatResponse
	st, code, body, err := c.post(RouteHeartbeat, workerID, profile, workerproto.HeartbeatRequest{
		BaseRequest:  baseRequest(workerID, profile),
		ActiveLeases: leases,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Renew performs POST renew for a lease reference.
func (c *BrokerClient) Renew(workerID, profile string, ref workerproto.LeaseRef) (int, string, workerproto.RenewResponse, error) {
	var out workerproto.RenewResponse
	st, code, body, err := c.post(RouteRenew, workerID, profile, workerproto.RenewRequest{
		BaseRequest: baseRequest(workerID, profile),
		JobID:       ref.JobID,
		AttemptID:   ref.AttemptID,
		Generation:  ref.Generation,
		LeaseToken:  ref.LeaseToken,
		Sequence:    ref.Sequence,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// SubmitResult performs POST result with an idempotency key.
func (c *BrokerClient) SubmitResult(workerID, profile string, report workerproto.ResultReport, idempotencyKey string) (int, string, workerproto.ResultResponse, error) {
	var out workerproto.ResultResponse
	st, code, body, err := c.post(RouteResult, workerID, profile, workerproto.ResultRequest{
		BaseRequest:    baseRequest(workerID, profile),
		Result:         report,
		IdempotencyKey: idempotencyKey,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}
