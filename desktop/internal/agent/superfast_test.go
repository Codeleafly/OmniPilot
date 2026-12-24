package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
	"github.com/Codeleafly/OmniPilot/desktop/internal/safety"
)

func TestBuildCompactSnapshotAndMatchSelector(t *testing.T) {
	elems := []protocol.UiElementDto{
		{ClassName: "Panel", Center: protocol.PointDto{X: 0, Y: 0}},
		{ClassName: "Button", Text: "Send", Clickable: true, Focused: true, Center: protocol.PointDto{X: 100, Y: 200}},
		{ClassName: "Button", Text: "Send Later", Clickable: true, Center: protocol.PointDto{X: 200, Y: 200}},
	}
	snap := buildCompactSnapshot(elems, "Chat", true, false, 50)
	if len(snap.Elements) != 2 {
		t.Fatalf("expected 2 compact elements, got %d", len(snap.Elements))
	}
	if snap.Elements[0]["focused"] != true {
		t.Fatalf("expected focused=true to be preserved in compact snapshot, got %#v", snap.Elements[0])
	}
	if snap.Hash == "" {
		t.Fatalf("expected non-empty snapshot hash")
	}

	ex, _ := matchUiElement(elems[1], &protocol.SelectorSpec{Text: "send"})
	if !ex {
		t.Fatalf("expected exact case-insensitive match for Send")
	}
	ex2, co2 := matchUiElement(elems[2], &protocol.SelectorSpec{Text: "send"})
	if ex2 || !co2 {
		t.Fatalf("expected partial (not exact) match for Send Later")
	}
}

func TestTransformImageBytesDownscaleJpegAndCrop(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 400, 200))
	for y := 0; y < 200; y++ {
		for x := 0; x < 400; x++ {
			img.Set(x, y, color.RGBA{R: 120, G: 180, B: 220, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}

	out, tr, ok := transformImageBytes(buf.Bytes(), 200, 75, "jpeg", &protocol.CropSpec{X: 50, Y: 20, W: 300, H: 150})
	if !ok || len(out) == 0 {
		t.Fatalf("expected successful image transform")
	}
	if tr["format"] != "jpeg" || tr["width"] != 200 || tr["offsetX"] != 50 {
		t.Fatalf("unexpected transform metadata: %#v", tr)
	}
}

func TestWaitConditionsMatch(t *testing.T) {
	elems := []protocol.UiElementDto{
		{Text: "Challenge passed", ContentDesc: "Done"},
	}
	if !waitConditionsMatch(elems, "Chrome", protocol.WaitForParams{TextContains: "passed", ContentDescGone: "Loading"}) {
		t.Fatalf("expected wait conditions to match")
	}
	if waitConditionsMatch(elems, "Chrome", protocol.WaitForParams{TextGone: "passed"}) {
		t.Fatalf("expected textGone to fail when text is present")
	}
}

func TestActionCacheStoresErrorsAndAvoidsStaleOrderEviction(t *testing.T) {
	d := &Dispatcher{Gate: safety.NewGate(false, false)}
	st := d.state()

	st.setAction("a1", "executed", map[string]any{"x": 1}, nil)
	res, hit, err := st.getCachedActionResult("a1")
	if !hit || err != nil {
		t.Fatalf("expected cached success, got hit=%v err=%v", hit, err)
	}
	m, ok := res.(map[string]any)
	if !ok || m["deduplicated"] != true {
		t.Fatalf("expected deduplicated flag, got %#v", res)
	}

	st.recordActionError("a2", protocol.CauseTargetNotFound)
	_, hit2, err2 := st.getCachedActionResult("a2")
	if !hit2 || err2 == nil {
		t.Fatalf("expected cached failure error, got hit=%v err=%v", hit2, err2)
	}

	// Pause error should NOT be cached
	st.recordActionError("a3", safety.ErrPausedByUser)
	if _, hit3, _ := st.getCachedActionResult("a3"); hit3 {
		t.Fatalf("expected ErrPausedByUser not to be cached")
	}

	// Updating an existing action ID should keep it valid
	st.setAction("a1", "executed", map[string]any{"x": 2}, nil)
	res3, hit3, err3 := st.getCachedActionResult("a1")
	if !hit3 || err3 != nil || res3.(map[string]any)["x"] != 2 {
		t.Fatalf("expected updated value for a1, got %#v err=%v", res3, err3)
	}
}

func TestComputeObserveDiff(t *testing.T) {
	e1 := protocol.UiElementDto{Text: "One", ResourceID: "id1", ClassName: "Button", Center: protocol.PointDto{X: 10, Y: 20}, Clickable: true}
	e2 := protocol.UiElementDto{Text: "Two", ResourceID: "id2", ClassName: "Button", Center: protocol.PointDto{X: 30, Y: 40}, Clickable: true}
	s1 := buildCompactSnapshot([]protocol.UiElementDto{e1}, "Win", true, false, 50)
	s2 := buildCompactSnapshot([]protocol.UiElementDto{e1, e2}, "Win", true, false, 50)

	diffSame := computeObserveDiff(&s1, &s1)
	if len(diffSame["added"].([]any)) != 0 || len(diffSame["removed"].([]any)) != 0 {
		t.Fatalf("expected empty diff for identical snapshots, got %#v", diffSame)
	}
	diffChanged := computeObserveDiff(&s1, &s2)
	if len(diffChanged["added"].([]any)) != 1 || len(diffChanged["removed"].([]any)) != 0 {
		t.Fatalf("expected 1 added and 0 removed, got %#v", diffChanged)
	}
}

func TestTransformImageBytesInvalidInputFallsBackSafely(t *testing.T) {
	raw := []byte("not-a-png")
	out, tr, ok := transformImageBytes(raw, 200, 75, "jpeg", nil)
	if ok || tr != nil || !bytes.Equal(out, raw) {
		t.Fatalf("expected safe fallback on invalid PNG bytes")
	}
}

func TestExecuteWorkflowPausedAbortsImmediately(t *testing.T) {
	gate := safety.NewGate(false, false)
	gate.TogglePaused()
	d := &Dispatcher{Gate: gate}
	raw := json.RawMessage(`{"steps":[{"type":"wait_ms","durationMs":10}]}`)
	_, err := d.executeWorkflow(context.Background(), nil, "wf-1", raw)
	if !errors.Is(err, safety.ErrPausedByUser) {
		t.Fatalf("expected ErrPausedByUser, got %v", err)
	}
}
