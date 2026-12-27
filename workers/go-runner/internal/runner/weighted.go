package runner

import (
	"context"
	"sync"
)

// WeightedSemaphore is a stdlib-only context-aware weighted semaphore using
// close-and-replace notification channels (no polling sleeps).
type WeightedSemaphore struct {
	mu   sync.Mutex
	cap  int64
	used int64
	ch   chan struct{}
}

func NewWeightedSemaphore(capacity int64) *WeightedSemaphore {
	if capacity <= 0 {
		capacity = 1
	}
	return &WeightedSemaphore{cap: capacity, ch: make(chan struct{})}
}

func (s *WeightedSemaphore) Capacity() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cap
}

func (s *WeightedSemaphore) Used() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.used
}

func (s *WeightedSemaphore) TryAcquire(weight int64) bool {
	if weight <= 0 || weight > s.Capacity() {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.used+weight > s.cap {
		return false
	}
	s.used += weight
	return true
}

func (s *WeightedSemaphore) Acquire(ctx context.Context, weight int64) error {
	if weight <= 0 {
		return nil
	}
	for {
		s.mu.Lock()
		if s.used+weight <= s.cap {
			s.used += weight
			s.mu.Unlock()
			return nil
		}
		ch := s.ch
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ch:
		}
	}
}

func (s *WeightedSemaphore) Release(weight int64) {
	if weight <= 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if weight > s.used {
		panic("runner: weighted semaphore released more than acquired")
	}
	s.used -= weight
	close(s.ch)
	s.ch = make(chan struct{})
}
