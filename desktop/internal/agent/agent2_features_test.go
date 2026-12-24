package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
	"github.com/Codeleafly/OmniPilot/desktop/internal/safety"
)

type agent2MockDriver struct {
	mockDriver
	pngBytes []byte
	tree     []protocol.UiElementDto
	gestures int
}

func (m *agent2MockDriver) CaptureScreenshotPNG(ctx context.Context, method string) (protocol.CapturedScreen, error) {
	return protocol.CapturedScreen{PngBytes: m.pngBytes, Method: "desktop"}, nil
}

func (m *agent2MockDriver) DumpUITree(ctx context.Context, includeAll bool) ([]protocol.UiElementDto, string, error) {
	return m.tree, "MockWindow", nil
}

func (m *agent2MockDriver) Gesture(ctx context.Context, p protocol.GestureParams) error {
	m.gestures += len(p.Strokes)
	return nil
}

func makeTestPNG(c color.RGBA) []byte {
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	for y := 0; y < 100; y++ {
		for x := 0; x < 100; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestAgent2DrawRegionHighlightDiffAndTakeoverGate(t *testing.T) {
	gate := safety.NewGate(false, false)
	if gate.NotifyUserInput() {
		t.Fatalf("expected NotifyUserInput not to pause when TakeoverAutoPause is disabled")
	}
	gate.SetTakeoverAutoPause(true)
	if !gate.NotifyUserInput() || !gate.IsPaused() {
		t.Fatalf("expected NotifyUserInput to auto-pause when TakeoverAutoPause is enabled")
	}
	gate.SetPaused(false)

	// Observe diff tracks changed elements accurately
	prev := &observeSnapshot{
		ActiveWindow: "Win",
		Hash:         "1111",
		Elements: []map[string]any{
			{"ref": "e1", "resourceId": "btn_save", "className": "Button", "text": "Save", "center": protocol.PointDto{X: 10, Y: 20}},
		},
	}
	curr := &observeSnapshot{
		ActiveWindow: "Win",
		Hash:         "2222",
		Elements: []map[string]any{
			{"ref": "e1", "resourceId": "btn_save", "className": "Button", "text": "Save", "center": protocol.PointDto{X: 50, Y: 60}},
		},
	}
	diff := computeObserveDiff(prev, curr)
	if len(diff["changed"].([]any)) != 1 {
		t.Fatalf("expected 1 changed element, got %+v", diff)
	}

	mock := &agent2MockDriver{
		pngBytes: makeTestPNG(color.RGBA{R: 10, G: 20, B: 30, A: 255}),
		tree: []protocol.UiElementDto{
			{Text: "Title", Center: protocol.PointDto{X: 10, Y: 10}, Editable: true, Enabled: true},
		},
	}
	d := &Dispatcher{Driver: mock, Gate: gate, DeviceName: "test"}
	sender := &mockSender{}

	// draw
	rawDraw, _ := json.Marshal(map[string]any{
		"strokes": []map[string]any{
			{"points": [][]int{{10, 10}, {40, 40}}, "durationMs": 20},
			{"points": [][]int{{50, 50}}, "durationMs": 15},
		},
	})
	d.Handle(context.Background(), sender, "d1", "draw", rawDraw, nil)
	if !sender.ok {
		t.Fatalf("draw failed: %+v", sender.errDto)
	}
	if mock.gestures != 1 {
		t.Fatalf("expected 1 gesture stroke dispatched, got %d", mock.gestures)
	}

	// region_hash
	rawReg, _ := json.Marshal(map[string]any{"x": 0, "y": 0, "w": 50, "h": 50})
	d.Handle(context.Background(), sender, "r1", "region_hash", rawReg, nil)
	if !sender.ok {
		t.Fatalf("region_hash failed: %+v", sender.errDto)
	}
	h1 := sender.data.(map[string]any)["hash"].(string)
	mock.pngBytes = makeTestPNG(color.RGBA{R: 250, G: 240, B: 230, A: 255})
	rawReg2, _ := json.Marshal(map[string]any{"x": 0, "y": 0, "w": 50, "h": 50, "prevHash": h1})
	d.Handle(context.Background(), sender, "r2", "region_hash", rawReg2, nil)
	if changed := sender.data.(map[string]any)["changed"].(bool); !changed {
		t.Fatalf("expected region_hash changed=true after pixel change")
	}

	// highlight returns honest ERR_UNSUPPORTED on headless desktop
	d.Handle(context.Background(), sender, "h1", "highlight", json.RawMessage(`{"x":10,"y":10}`), nil)
	if sender.ok || sender.errDto.Code != protocol.ErrUnsupported {
		t.Fatalf("expected ERR_UNSUPPORTED for headless highlight, got ok=%v err=%+v", sender.ok, sender.errDto)
	}

	// fill_form
	rawForm, _ := json.Marshal(map[string]any{
		"fields": []map[string]any{{"selector": map[string]any{"text": "Title"}, "text": "Hello", "clear": true}},
	})
	d.Handle(context.Background(), sender, "f1", "fill_form", rawForm, nil)
	if !sender.ok {
		t.Fatalf("fill_form failed: %+v", sender.errDto)
	}

	// Agent 4 parity checks: dense observe format, submitSelector validation, draw batch/gap clamp
	if _, err := protocol.ParseObserve(json.RawMessage(`{"format":"dense"}`)); err != nil {
		t.Fatalf("ParseObserve rejected dense format: %v", err)
	}
	if _, err := protocol.ParseFillForm(json.RawMessage(`{"fields":[{"selector":{"text":"A"},"text":"B"}],"submit":true,"submitSelector":{}}`)); err == nil {
		t.Fatalf("expected ParseFillForm to reject empty submitSelector")
	}
	dp, err := protocol.ParseDraw(json.RawMessage(`{"strokes":[{"points":[[1,1]]}],"batchSize":99,"gapMs":9999}`))
	if err != nil || dp.BatchSize != 10 || dp.GapMs != 500 {
		t.Fatalf("expected ParseDraw to clamp batchSize=10 gapMs=500, got %+v err=%v", dp, err)
	}
}
