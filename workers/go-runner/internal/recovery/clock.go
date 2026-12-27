// Package recovery implements TC-51 worker recovery fault-injection scenarios
// with a deterministic virtual clock and in-process fake orchestrator.
// Pure stdlib + read-only internal/contract and internal/sandbox imports.
package recovery

import (
	"sync"
	"time"
)

// Clock exposes wall time, monotonic elapsed time, and virtual timers.
// Lease and execution deadlines MUST be computed with Monotonic() so wall-clock
// skew (e.g. +/-30s between worker and Spring) cannot misfire them.
type Clock interface {
	Wall() time.Time
	Monotonic() time.Duration
	After(d time.Duration) <-chan time.Time
	NewTimer(d time.Duration) *Timer
}

// Timer is a manual-clock timer driven exclusively by ClockHub.Advance.
type Timer struct {
	hub  *ClockHub
	c    chan time.Time
	at   time.Duration
	stop bool
}

// C returns the notification channel for this timer.
func (t *Timer) C() <-chan time.Time { return t.c }

// Stop prevents a pending timer from firing.
func (t *Timer) Stop() bool {
	t.hub.mu.Lock()
	defer t.hub.mu.Unlock()
	was := !t.stop
	t.stop = true
	return was
}

// Reset reschedules a stopped or fired timer relative to current monotonic time.
func (t *Timer) Reset(d time.Duration) {
	t.hub.mu.Lock()
	defer t.hub.mu.Unlock()
	t.at = t.hub.mono + d
	t.stop = false
}

type clockClient struct {
	offset time.Duration
}

// ClockHub is a single authoritative monotonic timeline shared by server and
// worker clocks. Advancing the hub advances every client monotonically by the
// same duration while each client may observe a different wall-clock offset.
type ClockHub struct {
	mu      sync.Mutex
	mono    time.Duration
	base    time.Time
	timers  []*Timer
	clients []*clockClient
}

// NewClockHub starts virtual wall time at a fixed deterministic epoch.
func NewClockHub() *ClockHub {
	return &ClockHub{base: time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)}
}

// ServerClock returns a clock with zero wall-clock offset.
func (h *ClockHub) ServerClock() *VirtualClock { return h.Client(0) }

// Client creates a clock with a fixed wall-clock offset (e.g. -30s or +30s).
func (h *ClockHub) Client(wallOffset time.Duration) *VirtualClock {
	c := &clockClient{offset: wallOffset}
	h.mu.Lock()
	h.clients = append(h.clients, c)
	h.mu.Unlock()
	return &VirtualClock{hub: h, client: c}
}

// Advance moves monotonic time forward by d and fires all due timers
// deterministically in non-blocking order before returning.
func (h *ClockHub) Advance(d time.Duration) {
	h.mu.Lock()
	if d < 0 {
		h.mu.Unlock()
		panic("recovery: negative virtual clock advance")
	}
	h.mono += d
	due := make([]*Timer, 0)
	remaining := make([]*Timer, 0, len(h.timers))
	for _, t := range h.timers {
		if t.stop {
			continue
		}
		if h.mono >= t.at {
			due = append(due, t)
		} else {
			remaining = append(remaining, t)
		}
	}
	h.timers = remaining
	nowMono := h.mono
	h.mu.Unlock()

	for _, t := range due {
		t.c <- time.Time{}.Add(nowMono)
	}
}

// Monotonic returns current hub monotonic duration.
func (h *ClockHub) Monotonic() time.Duration {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.mono
}

// After registers a timer on the hub directly.
func (h *ClockHub) After(d time.Duration) <-chan time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()
	t := &Timer{hub: h, c: make(chan time.Time, 1), at: h.mono + d}
	h.timers = append(h.timers, t)
	return t.c
}

// VirtualClock is a Clock bound to one hub with a wall-clock skew offset.
type VirtualClock struct {
	hub    *ClockHub
	client *clockClient
}

func (v *VirtualClock) Wall() time.Time {
	v.hub.mu.Lock()
	defer v.hub.mu.Unlock()
	return v.hub.base.Add(v.hub.mono).Add(v.client.offset)
}

func (v *VirtualClock) Monotonic() time.Duration { return v.hub.Monotonic() }

func (v *VirtualClock) NewTimer(d time.Duration) *Timer {
	v.hub.mu.Lock()
	defer v.hub.mu.Unlock()
	t := &Timer{hub: v.hub, c: make(chan time.Time, 1), at: v.hub.mono + d}
	v.hub.timers = append(v.hub.timers, t)
	return t
}

func (v *VirtualClock) After(d time.Duration) <-chan time.Time {
	return v.NewTimer(d).C()
}
