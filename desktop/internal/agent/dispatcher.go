package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/Codeleafly/OmniPilot/desktop/internal/auth"
	"github.com/Codeleafly/OmniPilot/desktop/internal/files"
	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
	"github.com/Codeleafly/OmniPilot/desktop/internal/safety"
)

type BinarySender interface {
	SendCommandResponse(id string, ok bool, data any, cmdErr *protocol.CmdErrorDto) error
	SendBinaryPayload(id, kind, mime string, data []byte, sha256Hex string) (int, error)
}

type Dispatcher struct {
	Driver     platformDriver
	Gate       *safety.Gate
	Files      *files.Bridge
	DeviceName string
}

// platformDriver matches platform.Driver cleanly without circular imports.
type platformDriver interface {
	Platform() string
	OsVersion() string
	Capabilities() []string
	Permissions(shellAllowed bool) protocol.PermissionsState
	GetScreenInfo() (protocol.ScreenInfo, error)
	ActiveWindowTitle() string
	CaptureScreenshotPNG(ctx context.Context, method string) (protocol.CapturedScreen, error)
	DumpUITree(ctx context.Context, includeAll bool) ([]protocol.UiElementDto, string, error)
	Tap(ctx context.Context, p protocol.TapParams) error
	Click(ctx context.Context, p protocol.ClickParams) error
	Move(ctx context.Context, p protocol.MoveParams) error
	Scroll(ctx context.Context, p protocol.ScrollParams) error
	Swipe(ctx context.Context, p protocol.SwipeParams) error
	Pinch(ctx context.Context, p protocol.PinchParams) error
	MultiTap(ctx context.Context, p protocol.MultiTapParams) error
	TwoFingerSwipe(ctx context.Context, p protocol.TwoFingerSwipeParams) error
	Rotate(ctx context.Context, p protocol.RotateParams) error
	Joystick(ctx context.Context, p protocol.JoystickParams) error
	Gesture(ctx context.Context, p protocol.GestureParams) error
	TypeText(ctx context.Context, p protocol.TypeParams) error
	KeyCombo(ctx context.Context, p protocol.KeyParams) error
	Launch(ctx context.Context, p protocol.LaunchParams) (string, error)
	OpenURL(ctx context.Context, url string) error
	ListWindows(ctx context.Context) ([]protocol.WindowInfoDto, error)
	FocusWindow(ctx context.Context, p protocol.WindowsParams) (protocol.WindowInfoDto, error)
	GetClipboard(ctx context.Context) (string, error)
	SetClipboard(ctx context.Context, text string) error
	RecordAudioWAV(ctx context.Context, durationSec int, source string) (protocol.AudioCaptureResult, error)
	RunShell(ctx context.Context, p protocol.ShellParams) (protocol.ShellResult, error)
}

var ErrUnsupported = errors.New("operation unsupported on this platform")

func (d *Dispatcher) Handle(ctx context.Context, sender BinarySender, id, command string, rawParams json.RawMessage, uploaded []byte) {
	if d.Gate.IsPaused() && command != "device_info" {
		d.Gate.RecordLog(command+" blocked (paused)", false)
		_ = sender.SendCommandResponse(id, false, nil, &protocol.CmdErrorDto{
			Code:    protocol.ErrPausedByUser,
			Message: "Remote control is paused on the desktop agent.",
		})
		return
	}

	cmdCtx := ctx
	if command != "device_info" {
		var cancelCmd context.CancelFunc
		cmdCtx, cancelCmd = context.WithCancel(ctx)
		pauseCh := d.Gate.PauseChan()
		doneCh := make(chan struct{})
		go func() {
			select {
			case <-pauseCh:
				cancelCmd()
			case <-doneCh:
			}
		}()
		defer func() {
			close(doneCh)
			cancelCmd()
		}()
	}

	data, err := d.execute(cmdCtx, sender, id, command, rawParams, uploaded)
	if err != nil {
		if command != "device_info" && d.Gate.IsPaused() && !errors.Is(err, safety.ErrPausedByUser) {
			err = safety.ErrPausedByUser
		}
		code := mapErrorCode(err)
		d.Gate.RecordLog(fmt.Sprintf("%s (%s)", command, code), false)
		_ = sender.SendCommandResponse(id, false, nil, &protocol.CmdErrorDto{
			Code:    code,
			Message: err.Error(),
		})
		return
	}
	d.Gate.RecordLog(command, true)
	_ = sender.SendCommandResponse(id, true, data, nil)
}

func mapErrorCode(err error) string {
	switch {
	case errors.Is(err, protocol.CauseUnknownCommand):
		return protocol.ErrUnknownCommand
	case errors.Is(err, protocol.CauseInvalidPayload):
		return protocol.ErrInvalidPayload
	case errors.Is(err, protocol.CauseTargetNotFound):
		return protocol.ErrTargetNotFound
	case errors.Is(err, errAmbiguousTarget):
		return protocol.ErrAmbiguousTarget
	case errors.Is(err, protocol.CauseAudioBlocked):
		return protocol.ErrAudioBlockedByApp
	case errors.Is(err, protocol.CauseUnsupported), errors.Is(err, ErrUnsupported):
		return protocol.ErrUnsupported
	case errors.Is(err, safety.ErrPausedByUser):
		return protocol.ErrPausedByUser
	case errors.Is(err, safety.ErrUserDenied):
		return protocol.ErrUserDenied
	case errors.Is(err, files.ErrStoragePermission), errors.Is(err, os.ErrPermission):
		return protocol.ErrStoragePermission
	case errors.Is(err, context.DeadlineExceeded):
		return protocol.ErrTimeout
	default:
		return protocol.ErrInternal
	}
}

func (d *Dispatcher) execute(ctx context.Context, sender BinarySender, id, command string, rawParams json.RawMessage, uploaded []byte) (any, error) {
	switch command {
	case "device_info":
		screen, _ := d.Driver.GetScreenInfo()
		caps := d.Driver.Capabilities()
		if caps == nil {
			caps = []string{}
		}
		return map[string]any{
			"deviceName":     d.DeviceName,
			"platform":       d.Driver.Platform(),
			"osVersion":      d.Driver.OsVersion(),
			"arch":           runtime.GOARCH,
			"appVersion":     protocol.AppVersion,
			"capabilities":   caps,
			"activeWindow":   d.Driver.ActiveWindowTitle(),
			"paused":         d.Gate.IsPaused(),
			"screen":         screen,
			"screenOn":       true,
			"keyguardLocked": false,
			"keepAwake":      d.state().keepAwakeStatus(),
			"permissions":    d.Driver.Permissions(d.Gate.AllowShell()),
			"filesRoot":      d.Files.Root(),
			"batteryLevel":   -1,
		}, nil

	case "observe":
		return d.executeObserve(ctx, sender, id, rawParams)

	case "wait_for":
		return d.executeWaitFor(ctx, rawParams)

	case "workflow":
		return d.executeWorkflow(ctx, sender, id, rawParams)

	case "action_status":
		p, err := protocol.ParseActionStatus(rawParams)
		if err != nil {
			return nil, err
		}
		entry, ok := d.state().getAction(p.ActionID)
		if !ok {
			return map[string]any{"actionId": p.ActionID, "status": "unknown"}, nil
		}
		return map[string]any{
			"actionId":  entry.ActionID,
			"status":    entry.Status,
			"result":    entry.Result,
			"error":     entry.Error,
			"timestamp": entry.Timestamp,
		}, nil

	case "screen_keep_awake":
		return d.handleKeepAwake(rawParams)

	case "draw":
		return d.executeDraw(ctx, rawParams)

	case "region_hash":
		return d.executeRegionHash(ctx, rawParams)

	case "fill_form":
		return d.executeFillForm(ctx, sender, id, rawParams)

	case "highlight":
		return nil, fmt.Errorf("%w: desktop highlight overlay is unavailable on headless agent build", protocol.CauseUnsupported)

	case "ui_tree":
		p, err := protocol.ParseUiTree(rawParams)
		if err != nil {
			return nil, err
		}
		inc := d.Gate.IncludeAllNodes()
		if p.IncludeAll != nil {
			inc = *p.IncludeAll
		}
		elems, activeWin, err := d.Driver.DumpUITree(ctx, inc)
		if err != nil {
			return nil, err
		}
		if elems == nil {
			elems = []protocol.UiElementDto{}
		}
		screen, _ := d.Driver.GetScreenInfo()
		return map[string]any{
			"timestamp":    time.Now().UTC().Format(time.RFC3339Nano),
			"screen":       screen,
			"activeWindow": activeWin,
			"elementCount": len(elems),
			"elements":     elems,
		}, nil

	case "screenshot":
		return d.executeScreenshotEnhanced(ctx, sender, id, rawParams)

	case "tap", "long_press":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		if env.ActionID != "" {
			if cached, hit, cerr := d.state().getCachedActionResult(env.ActionID); hit {
				return cached, cerr
			}
		}
		var pt protocol.PointDto
		var matchedLabel string
		dur := 50
		if command == "long_press" {
			dur = 600
		}
		if env.Selector != nil {
			var err error
			pt, matchedLabel, err = d.resolveSelectorPoint(ctx, env.Selector)
			if err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
			var rawDur struct {
				DurationMs int `json:"durationMs"`
			}
			_ = json.Unmarshal(rawParams, &rawDur)
			if rawDur.DurationMs > 0 {
				dur = rawDur.DurationMs
			}
			if err := d.Driver.Tap(ctx, protocol.TapParams{X: pt.X, Y: pt.Y, DurationMs: dur}); err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
		} else {
			p, err := protocol.ParseTap(rawParams, command == "long_press")
			if err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
			pt = protocol.PointDto{X: p.X, Y: p.Y}
			if err := d.Driver.Tap(ctx, p); err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
		}
		res := map[string]any{"dispatched": true, "x": pt.X, "y": pt.Y}
		if matchedLabel != "" {
			res["matched"] = matchedLabel
		}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		if env.ActionID != "" {
			d.state().setAction(env.ActionID, "executed", res, nil)
		}
		return res, nil

	case "click":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		if env.ActionID != "" {
			if cached, hit, cerr := d.state().getCachedActionResult(env.ActionID); hit {
				return cached, cerr
			}
		}
		if env.Selector != nil {
			pt, matchedLabel, err := d.resolveSelectorPoint(ctx, env.Selector)
			if err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
			var cp protocol.ClickParams
			_ = json.Unmarshal(rawParams, &cp)
			cp.X = pt.X
			cp.Y = pt.Y
			if cp.Button == "" {
				cp.Button = "left"
			}
			if cp.Clicks <= 0 {
				cp.Clicks = 1
			}
			if cp.DurationMs <= 0 {
				cp.DurationMs = 50
			}
			if err := d.Driver.Click(ctx, cp); err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
			res := map[string]any{"dispatched": true, "x": pt.X, "y": pt.Y, "button": cp.Button, "clicks": cp.Clicks}
			if matchedLabel != "" {
				res["matched"] = matchedLabel
			}
			d.maybeAttachObserve(ctx, sender, id, env, res)
			if env.ActionID != "" {
				d.state().setAction(env.ActionID, "executed", res, nil)
			}
			return res, nil
		}
		p, err := protocol.ParseClick(rawParams)
		if err != nil {
			d.state().recordActionError(env.ActionID, err)
			return nil, err
		}
		if err := d.Driver.Click(ctx, p); err != nil {
			d.state().recordActionError(env.ActionID, err)
			return nil, err
		}
		res := map[string]any{"dispatched": true, "x": p.X, "y": p.Y, "button": p.Button, "clicks": p.Clicks}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		if env.ActionID != "" {
			d.state().setAction(env.ActionID, "executed", res, nil)
		}
		return res, nil

	case "move":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		p, err := protocol.ParseMove(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Move(ctx, p); err != nil {
			return nil, err
		}
		res := map[string]any{"dispatched": true}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "scroll":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		p, err := protocol.ParseScroll(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Scroll(ctx, p); err != nil {
			return nil, err
		}
		res := map[string]any{"dispatched": true}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "swipe":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		p, err := protocol.ParseSwipe(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Swipe(ctx, p); err != nil {
			return nil, err
		}
		res := map[string]any{"dispatched": true}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "pinch":
		p, err := protocol.ParsePinch(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Pinch(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true, "scale": p.Scale}, nil

	case "multi_tap":
		p, err := protocol.ParseMultiTap(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.MultiTap(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true, "fingerCount": len(p.Points)}, nil

	case "two_finger_swipe":
		p, err := protocol.ParseTwoFingerSwipe(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.TwoFingerSwipe(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true, "spacing": p.Spacing}, nil

	case "rotate":
		p, err := protocol.ParseRotate(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Rotate(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true, "angle": p.Angle}, nil

	case "joystick":
		p, err := protocol.ParseJoystick(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Joystick(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true, "buttonCount": len(p.Buttons)}, nil

	case "gesture":
		p, err := protocol.ParseGesture(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.Gesture(ctx, p); err != nil {
			return nil, err
		}
		return map[string]any{"dispatched": true}, nil

	case "combo":
		return d.executeCombo(ctx, rawParams)

	case "type":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		if env.ActionID != "" {
			if cached, hit, cerr := d.state().getCachedActionResult(env.ActionID); hit {
				return cached, cerr
			}
		}
		p, err := protocol.ParseType(rawParams)
		if err != nil {
			d.state().recordActionError(env.ActionID, err)
			return nil, err
		}
		var matchedLabel string
		if env.Selector != nil {
			pt, lbl, rerr := d.resolveSelectorPoint(ctx, env.Selector)
			if rerr != nil {
				d.state().recordActionError(env.ActionID, rerr)
				return nil, rerr
			}
			matchedLabel = lbl
			if err := d.Driver.Tap(ctx, protocol.TapParams{X: pt.X, Y: pt.Y, DurationMs: 50}); err != nil {
				d.state().recordActionError(env.ActionID, err)
				return nil, err
			}
			d.Gate.AwaitDelayUnlessPaused(ctx, 120*time.Millisecond)
		}
		if err := d.Driver.TypeText(ctx, p); err != nil {
			d.state().recordActionError(env.ActionID, err)
			return nil, err
		}
		res := map[string]any{"typed": true, "length": len(p.Text), "mode": p.Mode}
		if matchedLabel != "" {
			res["matched"] = matchedLabel
		}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		if env.ActionID != "" {
			d.state().setAction(env.ActionID, "executed", res, nil)
		}
		return res, nil

	case "key":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		p, err := protocol.ParseKey(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.KeyCombo(ctx, p); err != nil {
			return nil, err
		}
		res := map[string]any{"performed": true, "key": p.Key, "action": p.Action}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "launch":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		p, err := protocol.ParseLaunch(rawParams)
		if err != nil {
			return nil, err
		}
		launched, err := d.Driver.Launch(ctx, p)
		if err != nil {
			return nil, err
		}
		res := map[string]any{"launched": launched}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "open_url":
		env := protocol.ExtractSelectorEnvelope(rawParams)
		u, err := protocol.ParseOpenURL(rawParams)
		if err != nil {
			return nil, err
		}
		if err := d.Driver.OpenURL(ctx, u); err != nil {
			return nil, err
		}
		res := map[string]any{"opened": u}
		d.maybeAttachObserve(ctx, sender, id, env, res)
		return res, nil

	case "windows":
		p, err := protocol.ParseWindows(rawParams)
		if err != nil {
			return nil, err
		}
		if p.Action == "list" {
			wins, err := d.Driver.ListWindows(ctx)
			if err != nil {
				return nil, err
			}
			if wins == nil {
				wins = []protocol.WindowInfoDto{}
			}
			return map[string]any{"windows": wins}, nil
		}
		win, err := d.Driver.FocusWindow(ctx, p)
		if err != nil {
			return nil, err
		}
		return map[string]any{"focused": true, "id": win.ID, "title": win.Title, "pid": win.PID}, nil

	case "clipboard":
		p, err := protocol.ParseClipboard(rawParams)
		if err != nil {
			return nil, err
		}
		if p.Action == "set" {
			if err := d.Driver.SetClipboard(ctx, p.Text); err != nil {
				return nil, err
			}
			return map[string]any{"updated": true}, nil
		}
		txt, err := d.Driver.GetClipboard(ctx)
		if err != nil {
			return nil, err
		}
		return map[string]any{"text": txt}, nil

	case "audio":
		p, err := protocol.ParseAudio(rawParams)
		if err != nil {
			return nil, err
		}
		if d.Gate.IsPaused() {
			return nil, safety.ErrPausedByUser
		}
		capRes, err := d.Driver.RecordAudioWAV(ctx, p.DurationSec, p.Source)
		if err != nil {
			return nil, err
		}
		sha := auth.Sha256Hex(capRes.WavBytes)
		totalChunks, err := sender.SendBinaryPayload(id, "audio", "audio/wav", capRes.WavBytes, sha)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"durationSec":        capRes.DurationSec,
			"source":             capRes.Source,
			"sampleRate":         capRes.SampleRate,
			"channels":           capRes.Channels,
			"drmOrOptOutWarning": capRes.DrmOrOptOutWarning,
			"hasBinary":          true,
			"totalChunks":        totalChunks,
			"sha256":             sha,
		}, nil

	case "files.ls":
		p, err := protocol.ParseFiles(rawParams, true)
		if err != nil {
			return nil, err
		}
		entries, err := d.Files.List(p.Path)
		if err != nil {
			return nil, err
		}
		if entries == nil {
			entries = []protocol.FileEntryDto{}
		}
		return map[string]any{"path": p.Path, "entries": entries}, nil

	case "files.read":
		p, err := protocol.ParseFiles(rawParams, false)
		if err != nil {
			return nil, err
		}
		bytes, err := d.Files.Read(p.Path)
		if err != nil {
			return nil, err
		}
		sha := auth.Sha256Hex(bytes)
		totalChunks, err := sender.SendBinaryPayload(id, "file_download", "application/octet-stream", bytes, sha)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"path":        p.Path,
			"byteLength":  len(bytes),
			"hasBinary":   true,
			"totalChunks": totalChunks,
			"sha256":      sha,
		}, nil

	case "files.write":
		p, err := protocol.ParseFiles(rawParams, false)
		if err != nil {
			return nil, err
		}
		if uploaded == nil {
			return nil, fmt.Errorf("%w: missing binary upload payload for files.write", protocol.CauseInvalidPayload)
		}
		if p.Sha256 != "" && !strings.EqualFold(auth.Sha256Hex(uploaded), p.Sha256) {
			return nil, fmt.Errorf("%w: files.write SHA-256 checksum mismatch", protocol.CauseInvalidPayload)
		}
		ok := d.Gate.RequestConfirmationIfNeeded(
			ctx,
			"Write File",
			fmt.Sprintf("Allow remote agent to write %d bytes to %q?", len(uploaded), p.Path),
		)
		if !ok {
			return nil, fmt.Errorf("%w: user denied files.write to %s", safety.ErrUserDenied, p.Path)
		}
		written, err := d.Files.Write(p.Path, uploaded)
		if err != nil {
			return nil, err
		}
		return map[string]any{"path": p.Path, "bytesWritten": written}, nil

	case "files.mkdir":
		p, err := protocol.ParseFiles(rawParams, false)
		if err != nil {
			return nil, err
		}
		created, err := d.Files.Mkdir(p.Path)
		if err != nil {
			return nil, err
		}
		return map[string]any{"path": p.Path, "created": created}, nil

	case "shell":
		p, err := protocol.ParseShell(rawParams)
		if err != nil {
			return nil, err
		}
		if !d.Gate.AllowShell() {
			return nil, fmt.Errorf("%w: remote shell is disabled (start agent with --allow-shell to enable)", safety.ErrUserDenied)
		}
		ok := d.Gate.RequestConfirmationIfNeeded(
			ctx,
			"Run Shell Command",
			fmt.Sprintf("Allow remote agent to execute:\n%s", p.Command),
		)
		if !ok {
			return nil, fmt.Errorf("%w: user denied shell execution", safety.ErrUserDenied)
		}
		return d.Driver.RunShell(ctx, p)

	default:
		return nil, fmt.Errorf("%w: unknown command %q", protocol.CauseUnknownCommand, command)
	}
}

func (d *Dispatcher) executeCombo(ctx context.Context, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseCombo(rawParams)
	if err != nil {
		return nil, err
	}
	repeat := 1
	if p.Repeat != nil && *p.Repeat >= 1 {
		repeat = *p.Repeat
	}
	if len(p.Steps) == 0 {
		// Burst shorthand
		count := *p.Count
		intervalMs := 40
		if p.IntervalMs != nil {
			intervalMs = *p.IntervalMs
		}
		durMs := 30
		if p.DurationMs != nil {
			durMs = *p.DurationMs
		}
		jitter := 0
		if p.Jitter != nil {
			jitter = *p.Jitter
		}
		completed := 0
		for rep := 0; rep < repeat; rep++ {
			for i := 0; i < count; i++ {
				if d.Gate.IsPaused() {
					return nil, safety.ErrPausedByUser
				}
				tapP := protocol.TapParams{X: *p.X, Y: *p.Y, DurationMs: durMs, Human: p.Human, Jitter: jitter}
				if err := d.Driver.Tap(ctx, tapP); err != nil {
					return nil, err
				}
				completed++
				if i < count-1 && intervalMs > 0 {
					if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(intervalMs)*time.Millisecond) {
						return nil, safety.ErrPausedByUser
					}
				}
			}
			if rep < repeat-1 && intervalMs > 0 {
				if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(intervalMs)*time.Millisecond) {
					return nil, safety.ErrPausedByUser
				}
			}
		}
		return map[string]any{"completedSteps": completed, "totalSteps": count * repeat, "repeat": repeat, "dispatched": true}, nil
	}

	completed := 0
	for rep := 0; rep < repeat; rep++ {
		for i, st := range p.Steps {
			if d.Gate.IsPaused() {
				return nil, safety.ErrPausedByUser
			}
			var b json.RawMessage
			if i < len(p.RawSteps) {
				b = p.RawSteps[i]
			} else {
				b, _ = json.Marshal(st)
			}
			switch st.Type {
			case "wait":
				dur := 0
				if st.DurationMs != nil {
					dur = *st.DurationMs
				}
				if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(dur)*time.Millisecond) {
					return nil, safety.ErrPausedByUser
				}
			case "tap":
				tp, err := protocol.ParseTap(b, false)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Tap(ctx, tp); err != nil {
					return nil, err
				}
			case "click":
				cp, err := protocol.ParseClick(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Click(ctx, cp); err != nil {
					return nil, err
				}
			case "move":
				mp, err := protocol.ParseMove(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Move(ctx, mp); err != nil {
					return nil, err
				}
			case "scroll":
				sp, err := protocol.ParseScroll(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Scroll(ctx, sp); err != nil {
					return nil, err
				}
			case "swipe":
				sw, err := protocol.ParseSwipe(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Swipe(ctx, sw); err != nil {
					return nil, err
				}
			case "multi_tap":
				mt, err := protocol.ParseMultiTap(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.MultiTap(ctx, mt); err != nil {
					return nil, err
				}
			case "joystick":
				jp, err := protocol.ParseJoystick(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.Joystick(ctx, jp); err != nil {
					return nil, err
				}
			case "key":
				kp, err := protocol.ParseKey(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.KeyCombo(ctx, kp); err != nil {
					return nil, err
				}
			case "type":
				tp, err := protocol.ParseType(b)
				if err != nil {
					return nil, err
				}
				if err := d.Driver.TypeText(ctx, tp); err != nil {
					return nil, err
				}
			default:
				return nil, fmt.Errorf("%w: unsupported combo step type %q", protocol.CauseInvalidPayload, st.Type)
			}
			completed++
		}
	}
	return map[string]any{"completedSteps": completed, "totalSteps": len(p.Steps) * repeat, "repeat": repeat, "dispatched": true}, nil
}
