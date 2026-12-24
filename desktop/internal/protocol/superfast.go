package protocol

import (
	"encoding/json"
	"strings"
)

const (
	MaxWorkflowSteps  = 50
	MaxObserveElems   = 500
)

type SelectorSpec struct {
	Text        string `json:"text,omitempty"`
	ContentDesc string `json:"contentDesc,omitempty"`
	ResourceID  string `json:"resourceId,omitempty"`
	ClassName   string `json:"className,omitempty"`
	Ref         string `json:"ref,omitempty"`
	Nth         *int   `json:"nth,omitempty"`
	Contains    bool   `json:"contains,omitempty"`
}

func (s *SelectorSpec) IsEmpty() bool {
	if s == nil {
		return true
	}
	return strings.TrimSpace(s.Text) == "" &&
		strings.TrimSpace(s.ContentDesc) == "" &&
		strings.TrimSpace(s.ResourceID) == "" &&
		strings.TrimSpace(s.ClassName) == "" &&
		strings.TrimSpace(s.Ref) == ""
}

func ValidateSelector(s *SelectorSpec) error {
	if s == nil || s.IsEmpty() {
		return invalidPayload("selector requires at least one of: text, contentDesc, resourceId, className, ref")
	}
	if s.Nth != nil && (*s.Nth < 0 || *s.Nth > 1000) {
		return invalidPayload("selector.nth must be in [0, 1000]")
	}
	return nil
}

type ObserveParams struct {
	Compact         *bool  `json:"compact,omitempty"`
	Diff            bool   `json:"diff,omitempty"`
	InteractiveOnly bool   `json:"interactiveOnly,omitempty"`
	IncludeAll      bool   `json:"includeAll,omitempty"`
	Screenshot      string `json:"screenshot,omitempty"`
	Format          string `json:"format,omitempty"`
	MaxElements     int    `json:"maxElements,omitempty"`
}

func ParseObserve(raw json.RawMessage) (ObserveParams, error) {
	var p ObserveParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &p); err != nil {
			return p, invalidPayload("invalid observe params: %v", err)
		}
	}
	if p.Screenshot == "" {
		p.Screenshot = "none"
	}
	switch p.Screenshot {
	case "none", "thumb", "full":
	default:
		return p, invalidPayload("invalid observe screenshot mode %q", p.Screenshot)
	}
	if p.Format != "" && p.Format != "json" && p.Format != "text" && p.Format != "dense" {
		return p, invalidPayload("invalid observe format %q", p.Format)
	}
	if p.MaxElements == 0 {
		p.MaxElements = 200
	}
	if p.MaxElements < 1 || p.MaxElements > MaxObserveElems {
		return p, invalidPayload("maxElements must be in [1, %d]", MaxObserveElems)
	}
	return p, nil
}

type WaitForParams struct {
	Text                string `json:"text,omitempty"`
	TextContains        string `json:"textContains,omitempty"`
	TextGone            string `json:"textGone,omitempty"`
	ContentDesc         string `json:"contentDesc,omitempty"`
	ContentDescContains string `json:"contentDescContains,omitempty"`
	ContentDescGone     string `json:"contentDescGone,omitempty"`
	ResourceID          string `json:"resourceId,omitempty"`
	PackageName         string `json:"packageName,omitempty"`
	ClassName           string `json:"className,omitempty"`
	TimeoutMs           int    `json:"timeoutMs,omitempty"`
}

func ParseWaitFor(raw json.RawMessage) (WaitForParams, error) {
	var p WaitForParams
	if len(raw) == 0 || string(raw) == "null" {
		return p, invalidPayload("wait_for requires at least one condition")
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid wait_for params: %v", err)
	}
	hasCond := strings.TrimSpace(p.Text) != "" ||
		strings.TrimSpace(p.TextContains) != "" ||
		strings.TrimSpace(p.TextGone) != "" ||
		strings.TrimSpace(p.ContentDesc) != "" ||
		strings.TrimSpace(p.ContentDescContains) != "" ||
		strings.TrimSpace(p.ContentDescGone) != "" ||
		strings.TrimSpace(p.ResourceID) != "" ||
		strings.TrimSpace(p.PackageName) != "" ||
		strings.TrimSpace(p.ClassName) != ""
	if !hasCond {
		return p, invalidPayload("wait_for requires at least one condition")
	}
	if p.TimeoutMs == 0 {
		p.TimeoutMs = 15_000
	}
	if p.TimeoutMs < 100 || p.TimeoutMs > 300_000 {
		return p, invalidPayload("wait_for timeoutMs must be in [100, 300000]")
	}
	return p, nil
}

type ActionStatusParams struct {
	ActionID string `json:"actionId"`
}

func ParseActionStatus(raw json.RawMessage) (ActionStatusParams, error) {
	var p ActionStatusParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid action_status params: %v", err)
	}
	if strings.TrimSpace(p.ActionID) == "" || len(p.ActionID) > 128 {
		return p, invalidPayload("action_status requires non-empty actionId (<=128 chars)")
	}
	return p, nil
}

type ScreenKeepAwakeParams struct {
	Action     string `json:"action"`
	TimeoutMin int    `json:"timeoutMin,omitempty"`
}

func ParseScreenKeepAwake(raw json.RawMessage) (ScreenKeepAwakeParams, error) {
	var p ScreenKeepAwakeParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid screen_keep_awake params: %v", err)
	}
	switch p.Action {
	case "on", "off", "status":
	default:
		return p, invalidPayload("screen_keep_awake action must be on, off, or status")
	}
	if p.TimeoutMin != 0 && (p.TimeoutMin < 1 || p.TimeoutMin > 120) {
		return p, invalidPayload("timeoutMin must be in [1, 120]")
	}
	return p, nil
}

type CropSpec struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

type ScreenshotExtraParams struct {
	Method       string    `json:"method,omitempty"`
	IncludeUi    *bool     `json:"includeUi,omitempty"`
	MaxWidth     int       `json:"maxWidth,omitempty"`
	Quality      int       `json:"quality,omitempty"`
	Format       string    `json:"format,omitempty"`
	Crop         *CropSpec `json:"crop,omitempty"`
	Frames       int       `json:"frames,omitempty"`
	IntervalMs   int       `json:"intervalMs,omitempty"`
	ContactSheet bool      `json:"contactSheet,omitempty"`
}

func ParseScreenshotExtra(raw json.RawMessage) (ScreenshotExtraParams, error) {
	var p ScreenshotExtraParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &p); err != nil {
			return p, invalidPayload("invalid screenshot params: %v", err)
		}
	}
	if p.Method == "" {
		p.Method = "auto"
	}
	if p.MaxWidth != 0 && (p.MaxWidth < 64 || p.MaxWidth > 4096) {
		return p, invalidPayload("screenshot maxWidth must be in [64, 4096]")
	}
	if p.Quality != 0 && (p.Quality < 1 || p.Quality > 100) {
		return p, invalidPayload("screenshot quality must be in [1, 100]")
	}
	if p.Format != "" && p.Format != "png" && p.Format != "jpeg" {
		return p, invalidPayload("screenshot format must be png or jpeg")
	}
	if p.Crop != nil {
		if p.Crop.X < 0 || p.Crop.Y < 0 || p.Crop.W < 1 || p.Crop.H < 1 {
			return p, invalidPayload("screenshot crop requires x>=0, y>=0, w>=1, h>=1")
		}
	}
	if p.Frames != 0 && (p.Frames < 1 || p.Frames > 12) {
		return p, invalidPayload("screenshot frames must be in [1, 12]")
	}
	if p.IntervalMs != 0 && (p.IntervalMs < 50 || p.IntervalMs > 5000) {
		return p, invalidPayload("screenshot intervalMs must be in [50, 5000]")
	}
	return p, nil
}

type WorkflowParams struct {
	Steps               []json.RawMessage `json:"steps"`
	StopOnError         *bool             `json:"stopOnError,omitempty"`
	FinalObserve        *bool             `json:"finalObserve,omitempty"`
	KeepScreenOnMinutes int               `json:"keepScreenOnMinutes,omitempty"`
	ActionID            string            `json:"actionId,omitempty"`
}

func ParseWorkflow(raw json.RawMessage) (WorkflowParams, error) {
	var p WorkflowParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid workflow params: %v", err)
	}
	if len(p.Steps) == 0 || len(p.Steps) > MaxWorkflowSteps {
		return p, invalidPayload("workflow steps must contain 1..%d steps", MaxWorkflowSteps)
	}
	if p.KeepScreenOnMinutes < 0 || p.KeepScreenOnMinutes > 120 {
		return p, invalidPayload("keepScreenOnMinutes must be in [0, 120]")
	}
	return p, nil
}

type SelectorEnvelope struct {
	Selector      *SelectorSpec `json:"selector,omitempty"`
	ActionID      string        `json:"actionId,omitempty"`
	ReturnObserve bool          `json:"returnObserve,omitempty"`
	ObserveDiff   bool          `json:"observeDiff,omitempty"`
	SettleMs      *int          `json:"settleMs,omitempty"`
	Speed         string        `json:"speed,omitempty"`
}

func ExtractSelectorEnvelope(raw json.RawMessage) SelectorEnvelope {
	var env SelectorEnvelope
	if len(raw) > 0 && string(raw) != "null" {
		_ = json.Unmarshal(raw, &env)
	}
	return env
}

type DrawStrokeDto struct {
	Points     [][]int `json:"points"`
	DurationMs int     `json:"durationMs,omitempty"`
}

type DrawParams struct {
	Strokes   []DrawStrokeDto `json:"strokes"`
	BatchSize int             `json:"batchSize,omitempty"`
	GapMs     int             `json:"gapMs,omitempty"`
}

func ParseDraw(raw json.RawMessage) (DrawParams, error) {
	var p DrawParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid draw params: %v", err)
	}
	if len(p.Strokes) == 0 {
		return p, invalidPayload("draw requires non-empty strokes array")
	}
	if len(p.Strokes) > 2000 {
		return p, invalidPayload("draw supports at most 2000 strokes per call")
	}
	if p.BatchSize <= 0 {
		p.BatchSize = 8
	} else if p.BatchSize > 10 {
		p.BatchSize = 10
	}
	if p.GapMs < 0 {
		p.GapMs = 0
	} else if p.GapMs > 500 {
		p.GapMs = 500
	}
	return p, nil
}

type RegionHashParams struct {
	X        int    `json:"x"`
	Y        int    `json:"y"`
	W        int    `json:"w"`
	H        int    `json:"h"`
	PrevHash string `json:"prevHash,omitempty"`
}

func ParseRegionHash(raw json.RawMessage) (RegionHashParams, error) {
	var p RegionHashParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid region_hash params: %v", err)
	}
	if p.X < 0 || p.Y < 0 || p.W < 1 || p.H < 1 {
		return p, invalidPayload("region_hash requires x>=0, y>=0, w>=1, h>=1")
	}
	return p, nil
}

type FormFieldDto struct {
	Selector SelectorSpec `json:"selector"`
	Text     string       `json:"text"`
	Clear    bool         `json:"clear,omitempty"`
}

type FillFormParams struct {
	Fields         []FormFieldDto `json:"fields"`
	Submit         bool           `json:"submit,omitempty"`
	SubmitSelector *SelectorSpec  `json:"submitSelector,omitempty"`
}

func ParseFillForm(raw json.RawMessage) (FillFormParams, error) {
	var p FillFormParams
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, invalidPayload("invalid fill_form params: %v", err)
	}
	if len(p.Fields) == 0 || len(p.Fields) > 40 {
		return p, invalidPayload("fill_form requires 1..40 fields")
	}
	for i := range p.Fields {
		if err := ValidateSelector(&p.Fields[i].Selector); err != nil {
			return p, invalidPayload("fields[%d]: %v", i, err)
		}
	}
	if p.SubmitSelector != nil {
		if err := ValidateSelector(p.SubmitSelector); err != nil {
			return p, invalidPayload("submitSelector: %v", err)
		}
	}
	return p, nil
}
