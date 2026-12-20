package agent

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"testing"

	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
)

func TestBuildCompactSnapshotAndMatchSelector(t *testing.T) {
	elems := []protocol.UiElementDto{
		{ClassName: "Panel", Center: protocol.PointDto{X: 0, Y: 0}},
		{ClassName: "Button", Text: "Send", Clickable: true, Center: protocol.PointDto{X: 100, Y: 200}},
		{ClassName: "Button", Text: "Send Later", Clickable: true, Center: protocol.PointDto{X: 200, Y: 200}},
	}
	snap := buildCompactSnapshot(elems, "Chat", true, false, 50)
	if len(snap.Elements) != 2 {
		t.Fatalf("expected 2 compact elements, got %d", len(snap.Elements))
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
