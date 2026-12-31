package springclient

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"codenavi.dev/workers/go-runner/internal/runner"
)

// CapabilityRunner binds one judging capability to the client that claims for it
// and the executor that runs its work.
type CapabilityRunner struct {
	Client *Client
	Exec   JobExecutor
}

// Fleet runs one claim/heartbeat loop per judging capability over a single
// shared slot, host-RAM and run-budget admission gate.
//
// A worker process that serves several capabilities (CODENAVI_CAPABILITIES)
// must register a heartbeat for every capability so Spring routes each task to a
// live peer, while still admitting no more concurrent tasks than its slot budget
// allows. Per-capability gates would multiply both reservations.
type Fleet struct {
	scheduler *runner.Scheduler
	gate      *runner.HostGate
	loops     []*WorkerLoop
}

// NewFleet builds the shared admission gate and one loop per capability.
func NewFleet(runners []CapabilityRunner) (*Fleet, error) {
	if len(runners) == 0 {
		return nil, errors.New("at least one capability runner is required")
	}
	var first *Client
	for i, r := range runners {
		if r.Client == nil {
			return nil, fmt.Errorf("capability runner %d has no client", i)
		}
		if first == nil {
			first = r.Client
			continue
		}
		if !sameAdmissionIdentity(first.cfg, r.Client.cfg) {
			return nil, fmt.Errorf("capability %q does not share the fleet admission identity", r.Client.cfg.CapabilityKey)
		}
	}
	cfg := first.cfg
	sched := runner.NewScheduler(runner.SchedulerConfig{
		Slots:         cfg.TotalSlots,
		CompileBudget: int64(cfg.TotalSlots),
		RunBudget:     cfg.RunBudget,
	})
	budget := runner.NewHostBudget(cfg.HostMemoryLimitBytes)
	gate, err := runner.NewHostGate(runner.HostGateConfig{
		Scheduler:    sched,
		Budget:       budget,
		RunSemaphore: sched.RunSem(),
		TaskWeight:   cfg.TaskRunWeight,
	})
	if err != nil {
		sched.Close()
		return nil, err
	}
	loops := make([]*WorkerLoop, 0, len(runners))
	seen := make(map[string]struct{}, len(runners))
	for _, r := range runners {
		key := r.Client.cfg.CapabilityKey
		if _, dup := seen[key]; dup {
			sched.Close()
			return nil, fmt.Errorf("duplicate capability %q in one fleet", key)
		}
		seen[key] = struct{}{}
		loops = append(loops, newWorkerLoopWithSharedGate(r.Client, r.Exec, sched, gate))
	}
	return &Fleet{scheduler: sched, gate: gate, loops: loops}, nil
}

// sameAdmissionIdentity reports whether two capability clients may share one
// admission gate: the bootstrap identity and every slot/RAM/budget dimension
// must match, otherwise the gate's accounting would be wrong.
func sameAdmissionIdentity(a, b Config) bool {
	return a.WorkerID == b.WorkerID &&
		a.InstanceID == b.InstanceID &&
		a.TotalSlots == b.TotalSlots &&
		a.RunBudget == b.RunBudget &&
		a.TaskRunWeight == b.TaskRunWeight &&
		a.HostMemoryLimitBytes == b.HostMemoryLimitBytes &&
		a.TaskMemoryBytes == b.TaskMemoryBytes &&
		a.TaskDeadline == b.TaskDeadline &&
		a.CleanupTimeout == b.CleanupTimeout
}

// Capabilities returns the capability keys this fleet claims for.
func (f *Fleet) Capabilities() []string {
	keys := make([]string, 0, len(f.loops))
	for _, loop := range f.loops {
		keys = append(keys, loop.client.cfg.CapabilityKey)
	}
	return keys
}

// FreeSlots reports the shared gate's remaining admission slots.
func (f *Fleet) FreeSlots() int {
	if f.gate == nil {
		return 0
	}
	return f.gate.FreeSlots()
}

// QuarantinedSlots reports slots removed from admission by any capability loop.
func (f *Fleet) QuarantinedSlots() int {
	if f.gate == nil {
		return 0
	}
	return f.gate.QuarantinedSlots()
}

// Run starts every capability loop and returns the first fatal error. A clean
// parent-context cancellation stops all loops and returns nil.
func (f *Fleet) Run(ctx context.Context) error {
	if len(f.loops) == 0 {
		return errors.New("fleet has no capability loops")
	}
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var wg sync.WaitGroup
	var mu sync.Mutex
	var firstErr error
	for _, loop := range f.loops {
		wg.Add(1)
		go func(l *WorkerLoop) {
			defer wg.Done()
			if err := l.Run(runCtx); err != nil {
				mu.Lock()
				if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
				cancel()
			}
		}(loop)
	}
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	return firstErr
}

// Close releases the fleet-wide scheduler. Call it once after Run returns.
func (f *Fleet) Close() {
	if f.scheduler != nil {
		f.scheduler.Close()
	}
}
