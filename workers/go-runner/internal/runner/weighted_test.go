package runner

import (
	"context"
	"errors"
	"math"
	"testing"
	"time"
)

func TestPhaseBudgetLeaseLost(t *testing.T) {
	s := &Scheduler{compileSem: NewWeightedSemaphore(1), runSem: NewWeightedSemaphore(1)}
	p := &PhaseContext{sched: s}
	ctx, cancel := context.WithCancelCause(context.Background())
	cancel(ErrLeaseLost)
	for _, phase := range []func(context.Context, int64, func(context.Context) error) error{p.Compile, p.Run} {
		err := phase(ctx, 1, func(context.Context) error {
			t.Error("entered phase after lease loss")
			return nil
		})
		if !errors.Is(err, ErrLeaseLost) {
			t.Errorf("lost cancellation cause: %v", err)
		}
	}
}

func TestImpossibleWeightDoesNotBlock(t *testing.T) {
	s := NewWeightedSemaphore(1)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := s.Acquire(ctx, 2); !errors.Is(err, ErrWeightExceedsCapacity) || s.Used() != 0 {
		t.Fatalf("expected immediate capacity error, got %v", err)
	}
}

func TestWeightCannotOverflow(t *testing.T) {
	s := NewWeightedSemaphore(math.MaxInt64)
	if !s.TryAcquire(1) || s.TryAcquire(math.MaxInt64) || s.Used() != 1 {
		t.Fatalf("capacity accounting overflow: %d", s.Used())
	}
}
