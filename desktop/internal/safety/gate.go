package safety

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

var ErrPausedByUser = errors.New("remote control is paused on the device")
var ErrUserDenied = errors.New("action denied by user")

type CommandLogEntry struct {
	Timestamp string
	Summary   string
	OK        bool
}

type ConfirmPromptFunc func(ctx context.Context, title string, description string) bool

type Gate struct {
	paused            atomic.Bool
	confirmSensitive  atomic.Bool
	allowShell        atomic.Bool
	includeAllNodes   atomic.Bool
	takeoverAutoPause atomic.Bool
	lastUserInputNs   atomic.Int64

	pauseMu sync.Mutex
	pauseCh chan struct{}

	confirmMu sync.Mutex
	promptFn  ConfirmPromptFunc

	logMu      sync.Mutex
	recentLogs []CommandLogEntry
}

func NewGate(confirmSensitive, allowShell bool) *Gate {
	g := &Gate{
		pauseCh: make(chan struct{}),
	}
	g.confirmSensitive.Store(confirmSensitive)
	g.allowShell.Store(allowShell)
	return g
}

func (g *Gate) SetPromptFunc(fn ConfirmPromptFunc) {
	g.confirmMu.Lock()
	g.promptFn = fn
	g.confirmMu.Unlock()
}

func (g *Gate) IsPaused() bool { return g.paused.Load() }

func (g *Gate) SetPaused(p bool) {
	g.pauseMu.Lock()
	was := g.paused.Swap(p)
	if !was && p {
		close(g.pauseCh)
	} else if was && !p {
		g.pauseCh = make(chan struct{})
	}
	g.pauseMu.Unlock()
}

func (g *Gate) TogglePaused() bool {
	g.pauseMu.Lock()
	next := !g.paused.Load()
	g.paused.Store(next)
	if next {
		close(g.pauseCh)
	} else {
		g.pauseCh = make(chan struct{})
	}
	g.pauseMu.Unlock()
	return next
}

func (g *Gate) ConfirmSensitive() bool     { return g.confirmSensitive.Load() }
func (g *Gate) SetConfirmSensitive(v bool) { g.confirmSensitive.Store(v) }
func (g *Gate) AllowShell() bool           { return g.allowShell.Load() }
func (g *Gate) SetAllowShell(v bool)       { g.allowShell.Store(v) }
func (g *Gate) IncludeAllNodes() bool      { return g.includeAllNodes.Load() }
func (g *Gate) SetIncludeAllNodes(v bool)  { g.includeAllNodes.Store(v) }
func (g *Gate) TakeoverAutoPause() bool    { return g.takeoverAutoPause.Load() }
func (g *Gate) SetTakeoverAutoPause(v bool) { g.takeoverAutoPause.Store(v) }

// NotifyUserInput records physical mouse/keyboard input.
// When opt-in TakeoverAutoPause is enabled, physical input immediately pauses remote automation.
func (g *Gate) NotifyUserInput() bool {
	g.lastUserInputNs.Store(time.Now().UnixNano())
	if g.takeoverAutoPause.Load() && !g.paused.Load() {
		g.SetPaused(true)
		g.RecordLog("auto-paused (physical user takeover)", false)
		return true
	}
	return false
}

func (g *Gate) LastUserInputTime() time.Time {
	ns := g.lastUserInputNs.Load()
	if ns <= 0 {
		return time.Time{}
	}
	return time.Unix(0, ns)
}

func (g *Gate) PauseChan() <-chan struct{} {
	g.pauseMu.Lock()
	ch := g.pauseCh
	if g.paused.Load() {
		// Already closed
	}
	g.pauseMu.Unlock()
	return ch
}

func (g *Gate) AwaitDelayUnlessPaused(ctx context.Context, d time.Duration) bool {
	if g.paused.Load() {
		return false
	}
	if d <= 0 {
		return true
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-g.PauseChan():
		return false
	case <-timer.C:
		return !g.paused.Load()
	}
}

func (g *Gate) RequestConfirmationIfNeeded(ctx context.Context, title, description string) bool {
	if !g.confirmSensitive.Load() {
		return true
	}
	g.confirmMu.Lock()
	defer g.confirmMu.Unlock()
	if !g.confirmSensitive.Load() {
		return true
	}
	fn := g.promptFn
	if fn == nil {
		return false
	}
	cctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	return fn(cctx, title, description)
}

func (g *Gate) RecordLog(summary string, ok bool) {
	entry := CommandLogEntry{
		Timestamp: time.Now().Format("15:04:05"),
		Summary:   summary,
		OK:        ok,
	}
	g.logMu.Lock()
	g.recentLogs = append([]CommandLogEntry{entry}, g.recentLogs...)
	if len(g.recentLogs) > 25 {
		g.recentLogs = g.recentLogs[:25]
	}
	g.logMu.Unlock()
}

func (g *Gate) RecentLogs() []CommandLogEntry {
	g.logMu.Lock()
	defer g.logMu.Unlock()
	out := make([]CommandLogEntry, len(g.recentLogs))
	copy(out, g.recentLogs)
	return out
}
