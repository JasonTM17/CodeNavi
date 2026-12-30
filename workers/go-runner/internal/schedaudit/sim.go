//go:build audit

package schedaudit

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"sort"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
)

// Phase 47 model-simulation label: real runner.Scheduler Go code executing
// simulated jobs, a synthetic contest load schedule and wall-clock drain timers.
const Phase47ModelLabel = "go-scheduler-simulation"

type StatBlock struct {
	Count int     `json:"count"`
	Mean  float64 `json:"mean"`
	P50   float64 `json:"p50"`
	P95   float64 `json:"p95"`
	P99   float64 `json:"p99"`
	Max   float64 `json:"max"`
	Min   float64 `json:"min"`
}

type HistogramBucket struct {
	Bucket string `json:"bucket"`
	Count  int    `json:"count"`
}

type SimWorkerSpec struct {
	WorkerID        string  `json:"workerId"`
	Profile         string  `json:"profile"`
	SlotLimit       int     `json:"slotLimit"`
	CompileBudget   int64   `json:"compileBudget"`
	RunBudget       int64   `json:"runBudget"`
	SpeedMultiplier float64 `json:"speedMultiplier"`
}

type SimPerWorkerReport struct {
	WorkerID                     string    `json:"workerId"`
	Profile                      string    `json:"profile"`
	SlotLimit                    int       `json:"slotLimit"`
	PeakInUse                    int       `json:"peakInUse"`
	MaxSampleBusy                int       `json:"maxSampleBusy"`
	MaxSampleBusyPlusQuarantined int       `json:"maxSampleBusyPlusQuarantined"`
	ClaimsTotal                  int64     `json:"claimsTotal"`
	QueueWaitMs                  StatBlock `json:"queueWaitMs"`
	CanceledWhileQueued          int       `json:"canceledWhileQueued"`
	CanceledWhileRunning         int       `json:"canceledWhileRunning"`
	DrainCanceledPending         int       `json:"drainCanceledPending"`
	DrainTimeoutCanceled         int       `json:"drainTimeoutCanceled"`
	QuarantinedAtEnd             int       `json:"quarantinedAtEnd"`
	FreeSlotsAtEnd               int       `json:"freeSlotsAtEnd"`
	InUseAtEnd                   int       `json:"inUseAtEnd"`
	Deregistered                 bool      `json:"deregistered"`
	DrainCleanOK                 bool      `json:"drainCleanOK"`
	DrainTimeoutObserved         bool      `json:"drainTimeoutObserved"`
	SubmitAfterDrainRejected     bool      `json:"submitAfterDrainRejected"`
	ClaimsDeltaDuringDrain       int64     `json:"postDrainStartedDelta"`
	MaxBusyAfterQuarantine       int       `json:"maxBusyAfterQuarantine"`
	NeverExceededLimit           bool      `json:"neverExceededLimit"`
}

type SimSeriesPoint struct {
	TMs                  float64          `json:"tMs"`
	BusyByWorker         map[string]int   `json:"busyByWorker"`
	QuarantinedByWorker  map[string]int   `json:"quarantinedByWorker"`
	PendingByWorker      map[string]int   `json:"pendingByWorker"`
	ClaimsByWorker       map[string]int64 `json:"claimsByWorker"`
	InFlightJobAgeMeanMs float64          `json:"inFlightJobAgeMeanMs"`
	OldestQueuedJobAgeMs float64          `json:"oldestQueuedJobAgeMs"`
}

type Phase47Report struct {
	Model                      string               `json:"model"`
	RealCodePaths              []string             `json:"realCodePaths"`
	SimulatedAspects           string               `json:"simulatedAspects"`
	DurationMs                 float64              `json:"durationMs"`
	Workers                    []SimWorkerSpec      `json:"workers"`
	Submitted                  int                  `json:"submitted"`
	Started                    int                  `json:"started"`
	CompletedOK                int                  `json:"completedOK"`
	TerminalCount              int                  `json:"terminalCount"`
	UnstartedCount             int                  `json:"unstartedCount"`
	CanceledQueuedNeverStarted int                  `json:"canceledQueuedNeverStarted"`
	QueueWaitMs                StatBlock            `json:"queueWaitMs"`
	JobAgeMs                   StatBlock            `json:"jobAgeMs"`
	JobAgeHistogram            []HistogramBucket    `json:"jobAgeHistogram"`
	CancelCounts               map[string]int       `json:"cancelCounts"`
	PerWorker                  []SimPerWorkerReport `json:"perWorker"`
	SampleCount                int                  `json:"sampleCount"`
	LimitViolations            int                  `json:"limitViolations"`
	Invariants                 map[string]bool      `json:"invariants"`
	Series                     []SimSeriesPoint     `json:"series"`
}

type jobTrack struct {
	id         string
	workerIdx  int
	mode       string
	kind       string
	submitNano int64
	startNano  int64
	endNano    int64
	err        error
	done       bool
	h          *runner.Handle
}

func percentile(sortedVals []float64, p float64) float64 {
	if len(sortedVals) == 0 {
		return 0
	}
	idx := int(math.Ceil(p/100.0*float64(len(sortedVals)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sortedVals) {
		idx = len(sortedVals) - 1
	}
	return math.Round(sortedVals[idx]*100) / 100
}

func makeStat(vals []float64) StatBlock {
	if len(vals) == 0 {
		return StatBlock{}
	}
	cp := append([]float64(nil), vals...)
	sort.Float64s(cp)
	var sum float64
	for _, v := range cp {
		sum += v
	}
	return StatBlock{
		Count: len(cp),
		Mean:  math.Round((sum/float64(len(cp)))*100) / 100,
		P50:   percentile(cp, 50),
		P95:   percentile(cp, 95),
		P99:   percentile(cp, 99),
		Max:   math.Round(cp[len(cp)-1]*100) / 100,
		Min:   math.Round(cp[0]*100) / 100,
	}
}

func buildAgeHistogram(vals []float64) []HistogramBucket {
	edges := []struct {
		label string
		lo    float64
		hi    float64
	}{
		{"0-50", 0, 50},
		{"50-100", 50, 100},
		{"100-250", 100, 250},
		{"250-500", 250, 500},
		{"500-1000", 500, 1000},
		{"1000+", 1000, math.MaxFloat64},
	}
	out := make([]HistogramBucket, len(edges))
	for i, e := range edges {
		out[i].Bucket = e.label
		for _, v := range vals {
			if v >= e.lo && v < e.hi {
				out[i].Count++
			}
		}
	}
	return out
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return context.Cause(ctx)
	}
}

// RunSchedulerSimulation runs mixed short/long jobs, contest burst load, a slow
// worker, user cancels (queued and running), clean drain, drain timeout and slot
// quarantine against real runner.Scheduler instances.
func RunSchedulerSimulation() (*Phase47Report, error) {
	specs := []SimWorkerSpec{
		{WorkerID: "worker-a", Profile: "cpu-fast", SlotLimit: 4, CompileBudget: 3, RunBudget: 4, SpeedMultiplier: 1.0},
		{WorkerID: "worker-b", Profile: "cpu-fast-drain", SlotLimit: 4, CompileBudget: 3, RunBudget: 4, SpeedMultiplier: 1.0},
		{WorkerID: "worker-c", Profile: "slow-worker", SlotLimit: 2, CompileBudget: 1, RunBudget: 2, SpeedMultiplier: 2.0},
	}
	weights := map[string]int{"java": 2, "cpp": 2, "patterns": 2, "stdin_stdout": 1, "sysdesign": 1}
	scheds := make([]*runner.Scheduler, len(specs))
	for i, sp := range specs {
		scheds[i] = runner.NewScheduler(runner.SchedulerConfig{
			Slots: sp.SlotLimit, CompileBudget: sp.CompileBudget, RunBudget: sp.RunBudget, ModeWeights: weights,
		})
	}
	defer func() {
		for _, s := range scheds {
			s.Close()
		}
	}()

	t0 := time.Now()
	var mu sync.Mutex
	var tracks []*jobTrack
	var waiters sync.WaitGroup
	nextID := 0
	limitViolations := 0
	slotBeforeRunOK := true
	slotHeldDuringCleanup := true
	quarantineTimeNano := int64(0)
	maxBusyAfterQuarantine := 0

	// Sampler goroutine samples busy/quarantined/pending/claims and job ages.
	samples := make([]SimSeriesPoint, 0, 512)
	maxSampleBusy := make([]int, len(specs))
	maxSampleBusyPlusQ := make([]int, len(specs))
	stopSample := make(chan struct{})
	sampleDone := make(chan struct{})
	go func() {
		defer close(sampleDone)
		ticker := time.NewTicker(4 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopSample:
				return
			case now := <-ticker.C:
				pt := SimSeriesPoint{
					TMs:                 math.Round(float64(now.Sub(t0).Nanoseconds())/1e4) / 100,
					BusyByWorker:        map[string]int{},
					QuarantinedByWorker: map[string]int{},
					PendingByWorker:     map[string]int{},
					ClaimsByWorker:      map[string]int64{},
				}
				nowNano := now.UnixNano()
				mu.Lock()
				var ageSum, oldestQ float64
				inFlight := 0
				for _, tr := range tracks {
					if tr.done {
						continue
					}
					age := float64(nowNano-tr.submitNano) / 1e6
					ageSum += age
					inFlight++
					if tr.startNano == 0 && age > oldestQ {
						oldestQ = age
					}
				}
				mu.Unlock()
				if inFlight > 0 {
					pt.InFlightJobAgeMeanMs = math.Round((ageSum/float64(inFlight))*100) / 100
				}
				pt.OldestQueuedJobAgeMs = math.Round(oldestQ*100) / 100

				for i, s := range scheds {
					wid := specs[i].WorkerID
					busy := s.InUse()
					q := s.Quarantined()
					pt.BusyByWorker[wid] = busy
					pt.QuarantinedByWorker[wid] = q
					pt.PendingByWorker[wid] = s.PendingCount()
					pt.ClaimsByWorker[wid] = s.StartedCount()
					if busy > maxSampleBusy[i] {
						maxSampleBusy[i] = busy
					}
					if busy+q > maxSampleBusyPlusQ[i] {
						maxSampleBusyPlusQ[i] = busy + q
					}
					mu.Lock()
					if busy > specs[i].SlotLimit || busy+q > specs[i].SlotLimit {
						limitViolations++
					}
					if quarantineTimeNano > 0 && nowNano >= quarantineTimeNano {
						if busy > maxBusyAfterQuarantine {
							maxBusyAfterQuarantine = busy
						}
					}
					mu.Unlock()
				}
				mu.Lock()
				samples = append(samples, pt)
				mu.Unlock()
			}
		}
	}()

	modes := []string{"stdin_stdout", "java", "cpp", "patterns", "sysdesign"}
	submitJob := func(wIdx int, kind string, runMs float64, quarantineAfter bool) (*jobTrack, *runner.Handle, error) {
		mu.Lock()
		nextID++
		id := fmt.Sprintf("sim-job-%04d", nextID)
		mu.Unlock()
		mode := modes[nextID%len(modes)]
		sp := specs[wIdx]
		compileMs := 2.0
		if kind == "long" {
			compileMs = 6.0
		}
		tr := &jobTrack{id: id, workerIdx: wIdx, mode: mode, kind: kind, submitNano: time.Now().UnixNano()}
		fn := func(ctx context.Context, rc *runner.PhaseContext) error {
			startNano := time.Now().UnixNano()
			mu.Lock()
			tr.startNano = startNano
			if s := scheds[wIdx]; s.InUse() <= 0 || s.InUse() > sp.SlotLimit {
				slotBeforeRunOK = false
			}
			mu.Unlock()

			err := rc.Compile(ctx, 1, func(cctx context.Context) error {
				return sleepCtx(cctx, time.Duration(compileMs*sp.SpeedMultiplier*float64(time.Millisecond)))
			})
			if err != nil {
				return err
			}
			err = rc.Run(ctx, 1, func(rctx context.Context) error {
				return sleepCtx(rctx, time.Duration(runMs*sp.SpeedMultiplier*float64(time.Millisecond)))
			})
			if err != nil {
				return err
			}
			if quarantineAfter {
				// Unconfirmed cleanup -> quarantine slot permanently instead of release.
				rc.QuarantineSlot()
				mu.Lock()
				quarantineTimeNano = time.Now().UnixNano()
				mu.Unlock()
				return nil
			}
			// Normal cleanup runs BEFORE runJob releases lease.
			if err := sleepCtx(ctx, 3*time.Millisecond); err != nil {
				return err
			}
			mu.Lock()
			if scheds[wIdx].InUse() < 1 {
				slotHeldDuringCleanup = false
			}
			mu.Unlock()
			return nil
		}
		h, err := scheds[wIdx].Submit(context.Background(), runner.Job{ID: id, Mode: mode}, fn)
		if err != nil {
			return nil, nil, err
		}
		mu.Lock()
		tr.h = h // set under mu; RunFunc never reads tr.h
		tracks = append(tracks, tr)
		mu.Unlock()
		waiters.Add(1)
		go func(hh *runner.Handle, t *jobTrack) {
			defer waiters.Done()
			<-hh.Done()
			mu.Lock()
			t.done = true
			t.endNano = time.Now().UnixNano()
			t.err = hh.Err()
			mu.Unlock()
		}(h, tr)
		return tr, h, nil
	}

	rng := rand.New(rand.NewSource(47))
	shortDur := func() float64 { return 10 + rng.Float64()*16 } // 10-26ms
	longDur := func() float64 { return 65 + rng.Float64()*60 }  // 65-125ms
	durFor := func(kind string) float64 {
		if kind == "long" {
			return longDur()
		}
		return shortDur()
	}

	// Phase 1: mixed short/long arrivals over 200ms.
	phase1End := time.Now().Add(200 * time.Millisecond)
	i := 0
	for time.Now().Before(phase1End) {
		w := i % 3
		kind := "short"
		if i%3 == 1 {
			kind = "long"
		}
		if _, _, err := submitJob(w, kind, durFor(kind), false); err != nil {
			return nil, fmt.Errorf("phase1 submit: %w", err)
		}
		i++
		time.Sleep(10 * time.Millisecond)
	}

	// Phase 2: contest burst (110 jobs at once) across modes and workers.
	burstSizes := []int{45, 45, 20}
	for w, n := range burstSizes {
		for k := 0; k < n; k++ {
			kind := "short"
			if k%4 == 0 {
				kind = "long"
			}
			if _, _, err := submitJob(w, kind, durFor(kind), false); err != nil {
				return nil, fmt.Errorf("burst submit: %w", err)
			}
		}
	}

	// Cancel while queued: immediately cancel 12 jobs on slow worker backlog that
	// have not started yet. Assert none of them ever starts.
	canceledQueuedTargets := 0
	{
		mu.Lock()
		cands := []*jobTrack{}
		for j := len(tracks) - 1; j >= 0 && len(cands) < 12; j-- {
			tr := tracks[j]
			if tr.workerIdx == 2 && !tr.done && tr.startNano == 0 && tr.h != nil && !tr.h.StartedFlag() {
				cands = append(cands, tr)
			}
		}
		mu.Unlock()
		for _, tr := range cands {
			tr.h.Cancel()
			canceledQueuedTargets++
		}
	}
	// If fewer than 12 matched on slow worker (e.g. already dispatched), also
	// cancel queued jobs on worker-b until canceledQueuedTargets reaches 12.
	if canceledQueuedTargets < 12 {
		mu.Lock()
		cands := []*jobTrack{}
		for j := len(tracks) - 1; j >= 0 && len(cands) < (12-canceledQueuedTargets); j-- {
			tr := tracks[j]
			if !tr.done && tr.startNano == 0 && tr.h != nil && !tr.h.StartedFlag() {
				cands = append(cands, tr)
			}
		}
		mu.Unlock()
		for _, tr := range cands {
			tr.h.Cancel()
			canceledQueuedTargets++
		}
	}
	// Continue feeding worker-c (slow worker backlog) and general arrivals for 260ms.
	slowExtraEnd := time.Now().Add(260 * time.Millisecond)
	for k := 0; time.Now().Before(slowExtraEnd); k++ {
		if k%2 == 0 {
			if _, _, err := submitJob(2, "long", longDur(), false); err != nil {
				return nil, err
			}
		} else {
			if _, _, err := submitJob(k%2, "short", shortDur(), false); err != nil {
				return nil, err
			}
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Cancel while running: pick 4 currently running handles and cancel them.
	canceledRunningTargets := 0
	{
		mu.Lock()
		running := []*jobTrack{}
		for _, tr := range tracks {
			if tr.startNano != 0 && !tr.done && tr.h != nil && tr.h.StartedFlag() && len(running) < 4 {
				running = append(running, tr)
			}
		}
		mu.Unlock()
		for _, tr := range running {
			tr.h.Cancel()
			canceledRunningTargets++
		}
	}

	// Clean drain on worker-b while worker-a keeps running new jobs.
	// Submit a few long jobs so pending queue is non-empty at drain start.
	for k := 0; k < 6; k++ {
		if _, _, err := submitJob(1, "long", 90, false); err != nil {
			return nil, err
		}
	}
	time.Sleep(30 * time.Millisecond)
	bDrainCtx, bDrainCancel := context.WithTimeout(context.Background(), 3*time.Second)
	errBDrain := scheds[1].Shutdown(bDrainCtx)
	bDrainCancel()
	bAtDrainReturn := scheds[1].StartedCount()
	probeH, errProbeSubmit := scheds[1].Submit(context.Background(), runner.Job{ID: "post-drain-probe-b", Mode: "stdin_stdout"}, func(ctx context.Context, rc *runner.PhaseContext) error { return nil })
	_ = probeH
	submitAfterDrainRejectedB := errors.Is(errProbeSubmit, runner.ErrSchedulerDraining)
	// Worker-a continues to accept and run fresh work after worker-b drain; worker-b
	// must start ZERO new jobs in this post-drain window.
	for k := 0; k < 4; k++ {
		if _, _, err := submitJob(0, "short", shortDur(), false); err != nil {
			return nil, err
		}
	}
	time.Sleep(60 * time.Millisecond)
	postDrainStartedDelta := scheds[1].StartedCount() - bAtDrainReturn

	// Drain timeout on worker-c (slow worker, long jobs). Ensure >=2 fresh long
	// jobs have actually started on slots before calling Shutdown.
	freshHandles := make([]*runner.Handle, 0, 4)
	for k := 0; k < 4; k++ {
		_, h, err := submitJob(2, "long", 600, false)
		if err != nil {
			return nil, err
		}
		freshHandles = append(freshHandles, h)
	}
	freshDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(freshDeadline) {
		startedFresh := 0
		for _, h := range freshHandles {
			select {
			case <-h.Started():
				startedFresh++
			default:
			}
		}
		if startedFresh >= 2 {
			break
		}
		time.Sleep(2 * time.Millisecond)
	}
	runningAtDrainTimeout := scheds[2].InUse()
	cDrainCtx, cDrainCancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	errCDrain := scheds[2].Shutdown(cDrainCtx)
	cDrainCancel()
	// After drain timeout, all running jobs were signaled with ErrDrainTimeout;
	// wait bounded real time for runJob cleanup + lease release to finish.
	waitFreeDeadline := time.Now().Add(3 * time.Second)
	for scheds[2].InUse() > 0 && time.Now().Before(waitFreeDeadline) {
		time.Sleep(5 * time.Millisecond)
	}
	cInUseAfterTimeoutDrain := scheds[2].InUse()

	// Slot quarantine probe on worker-a (limit 4 -> at most 3 non-quarantined free slots).
	if _, _, err := submitJob(0, "short", 10, true); err != nil {
		return nil, err
	}
	qWaitDeadline := time.Now().Add(2 * time.Second)
	for scheds[0].Quarantined() < 1 && time.Now().Before(qWaitDeadline) {
		time.Sleep(5 * time.Millisecond)
	}
	quarantineObserved := scheds[0].Quarantined() == 1
	for k := 0; k < 8; k++ {
		if _, _, err := submitJob(0, "short", 12, false); err != nil {
			return nil, err
		}
	}
	time.Sleep(60 * time.Millisecond)

	// Clean drain of worker-a with generous timeout.
	aDrainCtx, aDrainCancel := context.WithTimeout(context.Background(), 3*time.Second)
	errADrain := scheds[0].Shutdown(aDrainCtx)
	aDrainCancel()
	close(stopSample)
	<-sampleDone

	// Wait for all handle waiter goroutines to record terminal state.
	waitDone := make(chan struct{})
	go func() { waiters.Wait(); close(waitDone) }()
	select {
	case <-waitDone:
	case <-time.After(5 * time.Second):
		return nil, errors.New("scheduler simulation timed out waiting for job terminal states")
	}

	mu.Lock()
	terminalCount := 0
	startedCount := 0
	completedOK := 0
	unstartedCount := 0
	canceledQueuedNeverStarted := 0
	cancelWhileQueued := 0
	cancelWhileRunning := 0
	drainPending := 0
	drainTimeout := 0
	var waits, ages []float64
	perWStats := make([]SimPerWorkerReport, len(specs))
	perWWait := make([][]float64, len(specs))
	for i := range specs {
		perWStats[i].SlotLimit = specs[i].SlotLimit
		perWStats[i].WorkerID = specs[i].WorkerID
		perWStats[i].Profile = specs[i].Profile
		perWStats[i].PeakInUse = scheds[i].PeakInUse()
		perWStats[i].MaxSampleBusy = maxSampleBusy[i]
		perWStats[i].MaxSampleBusyPlusQuarantined = maxSampleBusyPlusQ[i]
		perWStats[i].ClaimsTotal = scheds[i].StartedCount()
		perWStats[i].QuarantinedAtEnd = scheds[i].Quarantined()
		perWStats[i].FreeSlotsAtEnd = scheds[i].FreeSlots()
		perWStats[i].InUseAtEnd = scheds[i].InUse()
		perWStats[i].Deregistered = scheds[i].Deregistered()
		perWStats[i].NeverExceededLimit = scheds[i].PeakInUse() <= specs[i].SlotLimit && maxSampleBusy[i] <= specs[i].SlotLimit && maxSampleBusyPlusQ[i] <= specs[i].SlotLimit
	}
	perWStats[1].DrainCleanOK = errBDrain == nil
	perWStats[1].SubmitAfterDrainRejected = submitAfterDrainRejectedB
	perWStats[1].ClaimsDeltaDuringDrain = postDrainStartedDelta
	perWStats[2].DrainTimeoutObserved = errors.Is(errCDrain, context.DeadlineExceeded) && cInUseAfterTimeoutDrain == 0
	perWStats[0].MaxBusyAfterQuarantine = maxBusyAfterQuarantine
	perWStats[0].DrainCleanOK = errADrain == nil

	for _, tr := range tracks {
		pw := &perWStats[tr.workerIdx]
		if tr.done {
			terminalCount++
			ageMs := float64(tr.endNano-tr.submitNano) / 1e6
			ages = append(ages, ageMs)
		}
		startedFlag := tr.h != nil && tr.h.StartedFlag()
		err := tr.err
		if startedFlag {
			startedCount++
			if tr.startNano == 0 {
				slotBeforeRunOK = false
			} else {
				wMs := float64(tr.startNano-tr.submitNano) / 1e6
				waits = append(waits, wMs)
				perWWait[tr.workerIdx] = append(perWWait[tr.workerIdx], wMs)
			}
			if err == nil {
				completedOK++
			}
			if errors.Is(err, runner.ErrJobCanceled) {
				cancelWhileRunning++
				pw.CanceledWhileRunning++
			}
			if errors.Is(err, runner.ErrDrainTimeout) {
				drainTimeout++
				pw.DrainTimeoutCanceled++
			}
		} else {
			unstartedCount++
			if tr.startNano == 0 {
				canceledQueuedNeverStarted++
			}
			if errors.Is(err, runner.ErrJobCanceled) {
				cancelWhileQueued++
				pw.CanceledWhileQueued++
			}
			if errors.Is(err, runner.ErrSchedulerDraining) {
				drainPending++
				pw.DrainCanceledPending++
			}
		}
	}
	for i := range specs {
		perWStats[i].QueueWaitMs = makeStat(perWWait[i])
	}
	mu.Unlock()

	// Direct idempotent release probe on SlotLease: double Release never drops another slot.
	probeSched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	leaseCtx, leaseCancel := context.WithTimeout(context.Background(), time.Second)
	l1, errL1 := probeSched.AcquireSlot(leaseCtx)
	leaseCancel()
	if errL1 != nil {
		probeSched.Close()
		return nil, fmt.Errorf("acquire probe lease: %w", errL1)
	}
	l1.Release()
	l1.Release() // second call must be no-op via sync.Once
	releaseOnceIdempotent := probeSched.InUse() == 0 && probeSched.FreeSlots() == 2
	probeSched.Close()

	maxBusyOverall := 0
	for _, s := range samples {
		sum := 0
		for _, v := range s.BusyByWorker {
			sum += v
		}
		if sum > maxBusyOverall {
			maxBusyOverall = sum
		}
	}

	invariants := map[string]bool{
		"perWorkerLimitNeverExceeded": limitViolations == 0,
		"allPerWorkerLimitsRespected": func() bool {
			for _, pw := range perWStats {
				if !pw.NeverExceededLimit {
					return false
				}
			}
			return true
		}(),
		"localSlotBeforeRun":                         slotBeforeRunOK,
		"slotHeldDuringCleanup":                      slotHeldDuringCleanup,
		"releaseExactlyOnceAfterCleanup":             releaseOnceIdempotent && perWStats[0].InUseAtEnd == 0 && perWStats[1].InUseAtEnd == 0 && perWStats[2].InUseAtEnd == 0,
		"drainStopsNewClaims":                        errBDrain == nil && postDrainStartedDelta == 0 && submitAfterDrainRejectedB && perWStats[1].DrainCanceledPending >= 1,
		"drainTimeoutCancelsRunningAndReleasesSlots": errors.Is(errCDrain, context.DeadlineExceeded) && runningAtDrainTimeout >= 2 && drainTimeout >= runningAtDrainTimeout && cInUseAfterTimeoutDrain == 0,
		"quarantinedSlotNeverReused":                 quarantineObserved && perWStats[0].QuarantinedAtEnd == 1 && perWStats[0].InUseAtEnd == 0 && maxBusyAfterQuarantine <= specs[0].SlotLimit-1 && perWStats[0].FreeSlotsAtEnd == specs[0].SlotLimit-1,
		"canceledQueuedNeverStarted":                 canceledQueuedNeverStarted == unstartedCount && unstartedCount == cancelWhileQueued+drainPending && cancelWhileQueued >= canceledQueuedTargets-2,
		"allSlotsAccounted": perWStats[0].DrainCleanOK && perWStats[0].FreeSlotsAtEnd+perWStats[0].QuarantinedAtEnd+perWStats[0].InUseAtEnd == specs[0].SlotLimit &&
			perWStats[1].FreeSlotsAtEnd+perWStats[1].QuarantinedAtEnd+perWStats[1].InUseAtEnd == specs[1].SlotLimit &&
			perWStats[2].FreeSlotsAtEnd+perWStats[2].QuarantinedAtEnd+perWStats[2].InUseAtEnd == specs[2].SlotLimit,
		"allSubmittedJobsTerminal": terminalCount == len(tracks),
	}
	allOK := true
	for _, v := range invariants {
		if !v {
			allOK = false
		}
	}

	return &Phase47Report{
			Model:                      Phase47ModelLabel,
			RealCodePaths:              []string{"runner.NewScheduler", "Scheduler.Submit", "Scheduler.dispatchLoop", "Scheduler.AcquireSlot", "SlotLease.Release", "SlotLease.Quarantine", "PhaseContext.Compile", "PhaseContext.Run", "Scheduler.Shutdown", "Handle.Cancel"},
			SimulatedAspects:           "job durations, mode mix, contest burst arrival schedule, slow-worker speed multiplier, cleanup quarantine injection; real scheduler goroutines and wall-clock drain deadlines",
			DurationMs:                 math.Round(float64(time.Since(t0).Nanoseconds())/1e4) / 100,
			Workers:                    specs,
			Submitted:                  len(tracks),
			Started:                    startedCount,
			CompletedOK:                completedOK,
			TerminalCount:              terminalCount,
			UnstartedCount:             unstartedCount,
			CanceledQueuedNeverStarted: canceledQueuedNeverStarted,
			QueueWaitMs:                makeStat(waits),
			JobAgeMs:                   makeStat(ages),
			JobAgeHistogram:            buildAgeHistogram(ages),
			CancelCounts: map[string]int{
				"whileQueued":  cancelWhileQueued,
				"whileRunning": cancelWhileRunning,
				"drainPending": drainPending,
				"drainTimeout": drainTimeout,
				"totalAll":     cancelWhileQueued + cancelWhileRunning + drainPending + drainTimeout,
			},
			PerWorker:       perWStats,
			SampleCount:     len(samples),
			LimitViolations: limitViolations,
			Invariants:      invariants,
			Series:          samples,
		}, func() error {
			if !allOK {
				return fmt.Errorf("phase47 simulation invariants failed: %+v | errCDrain=%v cInUseAfterTO=%d runningAtTO=%d drainTO=%d perW2=%+v", invariants, errCDrain, cInUseAfterTimeoutDrain, runningAtDrainTimeout, drainTimeout, perWStats[2])
			}
			if len(samples) < 50 || maxBusyOverall == 0 {
				return fmt.Errorf("phase47 time series empty or flat: samples=%d maxBusy=%d", len(samples), maxBusyOverall)
			}
			return nil
		}()
}
