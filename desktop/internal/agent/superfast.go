package agent

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
	"strings"
	"sync"
	"time"

	"github.com/Codeleafly/OmniPilot/desktop/internal/auth"
	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
	"github.com/Codeleafly/OmniPilot/desktop/internal/safety"
)

const (
	actionCacheMax = 128
	actionCacheTTL = 5 * time.Minute
)

type cachedActionEntry struct {
	ActionID  string
	Status    string
	Result    any
	Error     *protocol.CmdErrorDto
	Timestamp string
	StoredAt  time.Time
}

type observeSnapshot struct {
	Timestamp    string
	ActiveWindow string
	Elements     []map[string]any
	RefMap       map[string]map[string]any
	Hash         string
}

type runtimeState struct {
	mu            sync.Mutex
	actions       map[string]cachedActionEntry
	actionOrder   []string
	lastObserve   *observeSnapshot
	keepAwakeRef  int
	keepAwakeExp  time.Time
}

var dispatcherStateMap sync.Map // map[*Dispatcher]*runtimeState

func (d *Dispatcher) state() *runtimeState {
	if existing, ok := dispatcherStateMap.Load(d); ok {
		return existing.(*runtimeState)
	}
	st := &runtimeState{
		actions: make(map[string]cachedActionEntry),
	}
	actual, _ := dispatcherStateMap.LoadOrStore(d, st)
	return actual.(*runtimeState)
}

func (s *runtimeState) getAction(actionID string) (cachedActionEntry, bool) {
	if actionID == "" {
		return cachedActionEntry{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked()
	e, ok := s.actions[actionID]
	return e, ok
}

func (s *runtimeState) setAction(actionID, status string, result any, cmdErr *protocol.CmdErrorDto) {
	if actionID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if _, existed := s.actions[actionID]; existed {
		for i, k := range s.actionOrder {
			if k == actionID {
				s.actionOrder = append(s.actionOrder[:i], s.actionOrder[i+1:]...)
				break
			}
		}
	}
	s.actions[actionID] = cachedActionEntry{
		ActionID:  actionID,
		Status:    status,
		Result:    result,
		Error:     cmdErr,
		Timestamp: now.UTC().Format(time.RFC3339Nano),
		StoredAt:  now,
	}
	s.actionOrder = append(s.actionOrder, actionID)
	s.pruneLocked()
}

func (s *runtimeState) pruneLocked() {
	now := time.Now()
	for k, e := range s.actions {
		if now.Sub(e.StoredAt) > actionCacheTTL {
			delete(s.actions, k)
		}
	}
	for len(s.actions) > actionCacheMax && len(s.actionOrder) > 0 {
		oldest := s.actionOrder[0]
		s.actionOrder = s.actionOrder[1:]
		if _, ok := s.actions[oldest]; ok {
			delete(s.actions, oldest)
		}
	}
}

func (s *runtimeState) getCachedActionResult(actionID string) (any, bool, error) {
	entry, ok := s.getAction(actionID)
	if !ok {
		return nil, false, nil
	}
	if entry.Status == "executed" {
		if m, isMap := entry.Result.(map[string]any); isMap {
			copied := make(map[string]any, len(m)+2)
			for k, v := range m {
				copied[k] = v
			}
			copied["deduplicated"] = true
			copied["actionId"] = actionID
			return copied, true, nil
		}
		return entry.Result, true, nil
	}
	if entry.Error != nil {
		return nil, true, fmt.Errorf("%s: %s", entry.Error.Code, entry.Error.Message)
	}
	return nil, true, errors.New("cached action failed")
}

func (s *runtimeState) recordActionError(actionID string, err error) {
	if actionID == "" || err == nil {
		return
	}
	if errors.Is(err, safety.ErrPausedByUser) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return
	}
	code := mapErrorCode(err)
	s.setAction(actionID, "failed", nil, &protocol.CmdErrorDto{
		Code:    code,
		Message: err.Error(),
	})
}

func (d *Dispatcher) maybeAttachObserve(ctx context.Context, sender BinarySender, id string, env protocol.SelectorEnvelope, res map[string]any) {
	if (!env.ReturnObserve && !env.ObserveDiff) || res == nil {
		return
	}
	if env.SettleMs != nil && *env.SettleMs > 0 {
		wait := *env.SettleMs
		if wait > 5000 {
			wait = 5000
		}
		d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(wait)*time.Millisecond)
	}
	rawObs, _ := json.Marshal(map[string]any{"compact": true, "diff": env.ObserveDiff})
	if obs, oerr := d.executeObserve(ctx, sender, id, rawObs); oerr == nil {
		res["observation"] = obs
	}
}

func (s *runtimeState) keepAwakeStatus() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	active := s.keepAwakeRef > 0 && (s.keepAwakeExp.IsZero() || now.Before(s.keepAwakeExp))
	if !active && !s.keepAwakeExp.IsZero() && now.After(s.keepAwakeExp) {
		s.keepAwakeRef = 0
		s.keepAwakeExp = time.Time{}
	}
	var expiresAt any
	if active && !s.keepAwakeExp.IsZero() {
		expiresAt = s.keepAwakeExp.UTC().Format(time.RFC3339Nano)
	}
	return map[string]any{
		"active":     active,
		"supported":  true,
		"leaseCount": s.keepAwakeRef,
		"expiresAt":  expiresAt,
		"reason":     "software lease active (OS display sleep inhibition is best-effort per platform)",
	}
}

func (d *Dispatcher) handleKeepAwake(rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseScreenKeepAwake(rawParams)
	if err != nil {
		return nil, err
	}
	st := d.state()
	st.mu.Lock()
	switch p.Action {
	case "on":
		timeoutMin := p.TimeoutMin
		if timeoutMin <= 0 {
			timeoutMin = 10
		}
		st.keepAwakeRef++
		exp := time.Now().Add(time.Duration(timeoutMin) * time.Minute)
		if exp.After(st.keepAwakeExp) {
			st.keepAwakeExp = exp
		}
	case "off":
		if st.keepAwakeRef > 0 {
			st.keepAwakeRef--
		}
		if st.keepAwakeRef == 0 {
			st.keepAwakeExp = time.Time{}
		}
	case "status":
	}
	st.mu.Unlock()
	return st.keepAwakeStatus(), nil
}

func isElementCompactKeep(el protocol.UiElementDto) bool {
	if el.Clickable || el.LongClickable || el.Editable || el.Scrollable || el.Checkable || el.Focused {
		return true
	}
	if strings.TrimSpace(el.Text) != "" || strings.TrimSpace(el.ContentDesc) != "" {
		return true
	}
	cls := strings.ToLower(el.ClassName)
	for _, hint := range []string{"button", "edit", "input", "check", "switch", "radio", "slider", "combo", "tab", "link"} {
		if strings.Contains(cls, hint) {
			return true
		}
	}
	return false
}

func buildCompactSnapshot(elems []protocol.UiElementDto, activeWin string, compact, interactiveOnly bool, maxElems int) observeSnapshot {
	if maxElems <= 0 {
		maxElems = 200
	}
	out := make([]map[string]any, 0, len(elems))
	refMap := make(map[string]map[string]any)
	hashBuf := strings.Builder{}
	hashBuf.WriteString(activeWin)

	idx := 0
	for _, el := range elems {
		if interactiveOnly {
			if !(el.Clickable || el.LongClickable || el.Editable || el.Scrollable || el.Checkable) {
				continue
			}
		} else if compact && !isElementCompactKeep(el) {
			continue
		}
		idx++
		if idx > maxElems {
			break
		}
		ref := fmt.Sprintf("e%d", idx)
		item := map[string]any{
			"ref":    ref,
			"center": el.Center,
			"bounds": el.Bounds,
		}
		if strings.TrimSpace(el.Text) != "" {
			item["text"] = strings.TrimSpace(el.Text)
		}
		if strings.TrimSpace(el.ContentDesc) != "" {
			item["contentDesc"] = strings.TrimSpace(el.ContentDesc)
		}
		if el.ResourceID != "" {
			item["resourceId"] = el.ResourceID
		}
		if el.ClassName != "" {
			item["className"] = el.ClassName
		}
		if el.Clickable {
			item["clickable"] = true
		}
		if el.Editable {
			item["editable"] = true
		}
		if el.Scrollable {
			item["scrollable"] = true
		}
		if el.Checked {
			item["checked"] = true
		}
		if el.Focused {
			item["focused"] = true
		}
		if !el.Enabled {
			item["enabled"] = false
		}
		out = append(out, item)
		refMap[ref] = item
		hashBuf.WriteString(fmt.Sprintf("\n%s|%s|%s|%d,%d|%v%v", el.Text, el.ContentDesc, el.ResourceID, el.Center.X, el.Center.Y, el.Clickable, el.Editable))
	}

	sum := sha1.Sum([]byte(hashBuf.String()))
	return observeSnapshot{
		Timestamp:    time.Now().UTC().Format(time.RFC3339Nano),
		ActiveWindow: activeWin,
		Elements:     out,
		RefMap:       refMap,
		Hash:         hex.EncodeToString(sum[:])[:16],
	}
}

func computeObserveDiff(prev, curr *observeSnapshot) map[string]any {
	if prev.Hash == curr.Hash {
		return map[string]any{"added": []any{}, "removed": []any{}, "changed": []any{}}
	}
	keyOf := func(el map[string]any) string {
		pt, _ := el["center"].(protocol.PointDto)
		return fmt.Sprintf("%v|%v|%v|%v|%d,%d", el["resourceId"], el["className"], el["text"], el["contentDesc"], pt.X, pt.Y)
	}
	stableID := func(el map[string]any) string {
		if rid, _ := el["resourceId"].(string); rid != "" {
			if txt, _ := el["text"].(string); txt != "" {
				return "id:" + rid + "|" + txt
			}
			return "id:" + rid
		}
		if txt, _ := el["text"].(string); txt != "" {
			cls, _ := el["className"].(string)
			return "lbl:" + cls + "|" + txt
		}
		return ""
	}
	prevSet := make(map[string]map[string]any, len(prev.Elements))
	prevStable := make(map[string]map[string]any)
	for _, el := range prev.Elements {
		prevSet[keyOf(el)] = el
		if sid := stableID(el); sid != "" {
			if _, ok := prevStable[sid]; !ok {
				prevStable[sid] = el
			}
		}
	}
	currSet := make(map[string]bool, len(curr.Elements))
	matchedPrev := make(map[string]bool)
	added := make([]any, 0)
	changed := make([]any, 0)
	for _, el := range curr.Elements {
		k := keyOf(el)
		currSet[k] = true
		if _, ok := prevSet[k]; ok {
			matchedPrev[k] = true
			continue
		}
		if sid := stableID(el); sid != "" {
			if oldEl, ok := prevStable[sid]; ok {
				okKey := keyOf(oldEl)
				if !matchedPrev[okKey] {
					matchedPrev[okKey] = true
					changed = append(changed, map[string]any{"ref": el["ref"], "from": oldEl, "to": el})
					continue
				}
			}
		}
		added = append(added, el)
	}
	removed := make([]any, 0)
	for k, el := range prevSet {
		if !currSet[k] && !matchedPrev[k] {
			removed = append(removed, el)
		}
	}
	return map[string]any{"added": added, "removed": removed, "changed": changed}
}

func (d *Dispatcher) executeObserve(ctx context.Context, sender BinarySender, id string, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseObserve(rawParams)
	if err != nil {
		return nil, err
	}
	compact := true
	if p.Compact != nil {
		compact = *p.Compact
	}
	includeAll := p.IncludeAll || d.Gate.IncludeAllNodes()
	elems, activeWin, err := d.Driver.DumpUITree(ctx, includeAll)
	if err != nil {
		return nil, err
	}
	screen, _ := d.Driver.GetScreenInfo()
	snap := buildCompactSnapshot(elems, activeWin, compact, p.InteractiveOnly, p.MaxElements)

	st := d.state()
	st.mu.Lock()
	prev := st.lastObserve
	st.lastObserve = &snap
	st.mu.Unlock()

	res := map[string]any{
		"timestamp":    snap.Timestamp,
		"screen":       screen,
		"activeWindow": snap.ActiveWindow,
		"elementCount": len(snap.Elements),
		"elements":     snap.Elements,
		"hash":         snap.Hash,
		"screenOn":     true,
		"keepAwake":    st.keepAwakeStatus(),
	}

	if p.Diff {
		if prev != nil && prev.ActiveWindow == snap.ActiveWindow {
			diff := computeObserveDiff(prev, &snap)
			res["full"] = false
			res["unchanged"] = prev.Hash == snap.Hash
			res["diff"] = diff
		} else {
			res["full"] = true
			if prev == nil {
				res["reason"] = "no_previous_snapshot"
			} else {
				res["reason"] = "context_changed"
			}
		}
	}

	if p.Screenshot == "thumb" || p.Screenshot == "full" {
		capRes, cerr := d.Driver.CaptureScreenshotPNG(ctx, "auto")
		if cerr == nil && len(capRes.PngBytes) > 0 {
			bytesOut := capRes.PngBytes
			mime := "image/png"
			var transform map[string]any
			if p.Screenshot == "thumb" {
				if scaled, t, ok := transformImageBytes(capRes.PngBytes, 360, 72, "jpeg", nil); ok {
					bytesOut = scaled
					mime = "image/jpeg"
					transform = t
				}
			}
			sha := auth.Sha256Hex(bytesOut)
			if totalChunks, serr := sender.SendBinaryPayload(id, "screenshot", mime, bytesOut, sha); serr == nil {
				res["hasBinary"] = true
				res["totalChunks"] = totalChunks
				res["sha256"] = sha
				if transform != nil {
					res["captureTransform"] = transform
				}
			}
		}
	}
	return res, nil
}

// transformImageBytes applies optional crop, nearest-neighbour downscale, and PNG/JPEG encoding with stdlib only.
func transformImageBytes(pngBytes []byte, maxWidth, quality int, format string, crop *protocol.CropSpec) ([]byte, map[string]any, bool) {
	if maxWidth <= 0 && (format == "" || format == "png") && crop == nil {
		return pngBytes, nil, false
	}
	src, err := png.Decode(bytes.NewReader(pngBytes))
	if err != nil {
		return pngBytes, nil, false
	}
	bounds := src.Bounds()
	offsetX, offsetY := 0, 0
	if crop != nil {
		sub := image.Rect(
			bounds.Min.X+crop.X,
			bounds.Min.Y+crop.Y,
			bounds.Min.X+crop.X+crop.W,
			bounds.Min.Y+crop.Y+crop.H,
		).Intersect(bounds)
		if !sub.Empty() {
			offsetX = sub.Min.X - bounds.Min.X
			offsetY = sub.Min.Y - bounds.Min.Y
			cropped := image.NewRGBA(image.Rect(0, 0, sub.Dx(), sub.Dy()))
			draw.Draw(cropped, cropped.Bounds(), src, sub.Min, draw.Src)
			src = cropped
			bounds = src.Bounds()
		}
	}

	scale := 1.0
	dstW := bounds.Dx()
	dstH := bounds.Dy()
	if maxWidth > 0 && dstW > maxWidth {
		scale = float64(maxWidth) / float64(dstW)
		dstW = maxWidth
		dstH = int(float64(bounds.Dy()) * scale)
		if dstH < 1 {
			dstH = 1
		}
		dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
		for y := 0; y < dstH; y++ {
			sy := bounds.Min.Y + y*bounds.Dy()/dstH
			for x := 0; x < dstW; x++ {
				sx := bounds.Min.X + x*bounds.Dx()/dstW
				dst.Set(x, y, src.At(sx, sy))
			}
		}
		src = dst
	}

	outFmt := format
	if outFmt == "" {
		outFmt = "png"
	}
	var buf bytes.Buffer
	if outFmt == "jpeg" {
		q := quality
		if q <= 0 {
			q = 80
		}
		if err := jpeg.Encode(&buf, src, &jpeg.Options{Quality: q}); err != nil {
			return pngBytes, nil, false
		}
	} else {
		if err := png.Encode(&buf, src); err != nil {
			return pngBytes, nil, false
		}
	}

	transform := map[string]any{
		"scale":   scale,
		"offsetX": offsetX,
		"offsetY": offsetY,
		"width":   dstW,
		"height":  dstH,
		"format":  outFmt,
	}
	if crop != nil {
		transform["crop"] = crop
	}
	return buf.Bytes(), transform, true
}

func (d *Dispatcher) executeScreenshotEnhanced(ctx context.Context, sender BinarySender, id string, rawParams json.RawMessage) (any, error) {
	extra, err := protocol.ParseScreenshotExtra(rawParams)
	if err != nil {
		return nil, err
	}
	includeUi := true
	if extra.IncludeUi != nil {
		includeUi = *extra.IncludeUi
	}
	frames := extra.Frames
	if frames <= 0 {
		frames = 1
	}
	intervalMs := extra.IntervalMs
	if intervalMs <= 0 {
		intervalMs = 200
	}

	capRes, err := d.Driver.CaptureScreenshotPNG(ctx, extra.Method)
	if err != nil {
		return nil, err
	}
	outBytes, transform, transformed := transformImageBytes(capRes.PngBytes, extra.MaxWidth, extra.Quality, extra.Format, extra.Crop)
	mime := "image/png"
	if transformed && extra.Format == "jpeg" {
		mime = "image/jpeg"
	}

	var seriesFrames []map[string]any
	if frames > 1 {
		seriesFrames = make([]map[string]any, 0, frames)
		seriesFrames = append(seriesFrames, map[string]any{
			"index":     0,
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"format":    strings.TrimPrefix(mime, "image/"),
			"base64":    base64.StdEncoding.EncodeToString(outBytes),
		})
		for i := 1; i < frames; i++ {
			if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(intervalMs)*time.Millisecond) {
				break
			}
			fCap, ferr := d.Driver.CaptureScreenshotPNG(ctx, extra.Method)
			if ferr != nil {
				break
			}
			fb, _, fTransformed := transformImageBytes(fCap.PngBytes, extra.MaxWidth, extra.Quality, extra.Format, extra.Crop)
			fMime := "image/png"
			if fTransformed && extra.Format == "jpeg" {
				fMime = "image/jpeg"
			}
			seriesFrames = append(seriesFrames, map[string]any{
				"index":     i,
				"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
				"format":    strings.TrimPrefix(fMime, "image/"),
				"base64":    base64.StdEncoding.EncodeToString(fb),
			})
		}
	}

	elems := []protocol.UiElementDto{}
	activeWin := capRes.ActiveWindow
	if includeUi {
		if tree, aw, derr := d.Driver.DumpUITree(ctx, d.Gate.IncludeAllNodes()); derr == nil {
			if tree != nil {
				elems = tree
			}
			if aw != "" {
				activeWin = aw
			}
		}
	}

	sha := auth.Sha256Hex(outBytes)
	totalChunks, err := sender.SendBinaryPayload(id, "screenshot", mime, outBytes, sha)
	if err != nil {
		return nil, err
	}
	res := map[string]any{
		"timestamp":     time.Now().UTC().Format(time.RFC3339Nano),
		"screen":        capRes.Screen,
		"activeWindow":  activeWin,
		"captureMethod": capRes.Method,
		"elementCount":  len(elems),
		"elements":      elems,
		"hasBinary":     true,
		"totalChunks":   totalChunks,
		"sha256":        sha,
		"format":        strings.TrimPrefix(mime, "image/"),
	}
	if transform != nil {
		res["captureTransform"] = transform
	}
	if len(seriesFrames) > 0 {
		res["frames"] = seriesFrames
		res["seriesFallback"] = true
	}
	return res, nil
}

func matchUiElement(el protocol.UiElementDto, sel *protocol.SelectorSpec) (exact bool, contains bool) {
	exact = true
	contains = true
	if sel.Text != "" {
		want := strings.ToLower(strings.TrimSpace(sel.Text))
		got := strings.ToLower(strings.TrimSpace(el.Text))
		if got != want {
			exact = false
		}
		if !strings.Contains(got, want) {
			contains = false
		}
	}
	if sel.ContentDesc != "" {
		want := strings.ToLower(strings.TrimSpace(sel.ContentDesc))
		got := strings.ToLower(strings.TrimSpace(el.ContentDesc))
		if got != want {
			exact = false
		}
		if !strings.Contains(got, want) {
			contains = false
		}
	}
	if sel.ResourceID != "" {
		want := strings.ToLower(strings.TrimSpace(sel.ResourceID))
		got := strings.ToLower(strings.TrimSpace(el.ResourceID))
		if got != want && !strings.HasSuffix(got, "/"+want) {
			exact = false
		}
		if !strings.Contains(got, want) {
			contains = false
		}
	}
	if sel.ClassName != "" {
		want := strings.ToLower(strings.TrimSpace(sel.ClassName))
		got := strings.ToLower(strings.TrimSpace(el.ClassName))
		if got != want && !strings.HasSuffix(got, "."+want) {
			exact = false
		}
		if !strings.Contains(got, want) {
			contains = false
		}
	}
	return exact, contains
}

var errAmbiguousTarget = errors.New("ambiguous target")

func (d *Dispatcher) resolveSelectorPoint(ctx context.Context, sel *protocol.SelectorSpec) (protocol.PointDto, string, error) {
	if err := protocol.ValidateSelector(sel); err != nil {
		return protocol.PointDto{}, "", err
	}
	if sel.Ref != "" {
		st := d.state()
		st.mu.Lock()
		snap := st.lastObserve
		st.mu.Unlock()
		if snap != nil {
			if item, ok := snap.RefMap[sel.Ref]; ok {
				if pt, ok := item["center"].(protocol.PointDto); ok {
					return pt, sel.Ref, nil
				}
			}
		}
		return protocol.PointDto{}, "", fmt.Errorf("%w: cached ref %q not found", protocol.CauseTargetNotFound, sel.Ref)
	}

	elems, _, err := d.Driver.DumpUITree(ctx, true)
	if err != nil {
		return protocol.PointDto{}, "", err
	}
	var exact []protocol.UiElementDto
	var partial []protocol.UiElementDto
	for _, el := range elems {
		ex, co := matchUiElement(el, sel)
		if ex && !sel.Contains {
			exact = append(exact, el)
		} else if co {
			partial = append(partial, el)
		}
	}
	matches := partial
	if !sel.Contains && len(exact) > 0 {
		matches = exact
	}
	if len(matches) == 0 {
		return protocol.PointDto{}, "", fmt.Errorf("%w: no UI element matched selector", protocol.CauseTargetNotFound)
	}
	if sel.Nth != nil {
		if *sel.Nth >= len(matches) {
			return protocol.PointDto{}, "", fmt.Errorf("%w: selector nth=%d out of range (%d matches)", protocol.CauseTargetNotFound, *sel.Nth, len(matches))
		}
		m := matches[*sel.Nth]
		return m.Center, m.Text, nil
	}
	if len(matches) > 1 {
		return protocol.PointDto{}, "", fmt.Errorf("%w: selector matched %d elements; pass nth or ref", errAmbiguousTarget, len(matches))
	}
	return matches[0].Center, matches[0].Text, nil
}

func waitConditionsMatch(elems []protocol.UiElementDto, activeWin string, conds protocol.WaitForParams) bool {
	if conds.PackageName != "" && !strings.Contains(strings.ToLower(activeWin), strings.ToLower(conds.PackageName)) {
		return false
	}
	checkPresent := func(want string, exact bool, field func(protocol.UiElementDto) string) bool {
		q := strings.ToLower(want)
		for _, el := range elems {
			v := strings.ToLower(strings.TrimSpace(field(el)))
			if exact && v == q {
				return true
			}
			if !exact && strings.Contains(v, q) {
				return true
			}
		}
		return false
	}
	if conds.Text != "" && !checkPresent(conds.Text, true, func(e protocol.UiElementDto) string { return e.Text }) {
		return false
	}
	if conds.TextContains != "" && !checkPresent(conds.TextContains, false, func(e protocol.UiElementDto) string { return e.Text }) {
		return false
	}
	if conds.TextGone != "" && checkPresent(conds.TextGone, false, func(e protocol.UiElementDto) string { return e.Text }) {
		return false
	}
	if conds.ContentDesc != "" && !checkPresent(conds.ContentDesc, true, func(e protocol.UiElementDto) string { return e.ContentDesc }) {
		return false
	}
	if conds.ContentDescContains != "" && !checkPresent(conds.ContentDescContains, false, func(e protocol.UiElementDto) string { return e.ContentDesc }) {
		return false
	}
	if conds.ContentDescGone != "" && checkPresent(conds.ContentDescGone, false, func(e protocol.UiElementDto) string { return e.ContentDesc }) {
		return false
	}
	if conds.ResourceID != "" && !checkPresent(conds.ResourceID, false, func(e protocol.UiElementDto) string { return e.ResourceID }) {
		return false
	}
	if conds.ClassName != "" && !checkPresent(conds.ClassName, false, func(e protocol.UiElementDto) string { return e.ClassName }) {
		return false
	}
	return true
}

func (d *Dispatcher) executeWaitFor(ctx context.Context, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseWaitFor(rawParams)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	deadline := start.Add(time.Duration(p.TimeoutMs) * time.Millisecond)
	var lastSnap observeSnapshot
	for {
		elems, activeWin, derr := d.Driver.DumpUITree(ctx, false)
		if derr == nil {
			lastSnap = buildCompactSnapshot(elems, activeWin, true, false, 200)
			if waitConditionsMatch(elems, activeWin, p) {
				return map[string]any{
					"found":     true,
					"elapsedMs": time.Since(start).Milliseconds(),
					"lastSeen": map[string]any{
						"activeWindow": lastSnap.ActiveWindow,
						"elements":     lastSnap.Elements,
						"hash":         lastSnap.Hash,
					},
				}, nil
			}
		}
		if time.Now().After(deadline) {
			return map[string]any{
				"found":     false,
				"elapsedMs": time.Since(start).Milliseconds(),
				"lastSeen": map[string]any{
					"activeWindow": lastSnap.ActiveWindow,
					"elements":     lastSnap.Elements,
					"hash":         lastSnap.Hash,
				},
			}, nil
		}
		if !d.Gate.AwaitDelayUnlessPaused(ctx, 150*time.Millisecond) {
			return nil, context.Canceled
		}
	}
}

func (d *Dispatcher) executeWorkflow(ctx context.Context, sender BinarySender, id string, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseWorkflow(rawParams)
	if err != nil {
		return nil, err
	}
	if p.ActionID != "" {
		if cached, hit, cerr := d.state().getCachedActionResult(p.ActionID); hit {
			return cached, cerr
		}
	}
	stopOnError := true
	if p.StopOnError != nil {
		stopOnError = *p.StopOnError
	}
	finalObserve := true
	if p.FinalObserve != nil {
		finalObserve = *p.FinalObserve
	}

	if p.KeepScreenOnMinutes > 0 {
		rawOn, _ := json.Marshal(map[string]any{"action": "on", "timeoutMin": p.KeepScreenOnMinutes})
		_, _ = d.handleKeepAwake(rawOn)
		defer func() {
			rawOff, _ := json.Marshal(map[string]any{"action": "off"})
			_, _ = d.handleKeepAwake(rawOff)
		}()
	}

	results := make([]map[string]any, 0, len(p.Steps))
	stoppedAt := any(nil)
	for i, rawStep := range p.Steps {
		if d.Gate.IsPaused() {
			return nil, safety.ErrPausedByUser
		}
		var hdr struct {
			Type       string `json:"type"`
			ActionID   string `json:"actionId,omitempty"`
			DurationMs int    `json:"durationMs,omitempty"`
		}
		t0 := time.Now()
		if err := json.Unmarshal(rawStep, &hdr); err != nil {
			res := map[string]any{"index": i, "type": "unknown", "status": "error", "ms": time.Since(t0).Milliseconds(), "error": map[string]any{"code": protocol.ErrInvalidPayload, "message": err.Error()}}
			results = append(results, res)
			if stopOnError {
				stoppedAt = i
				break
			}
			continue
		}
		var stepData any
		var stepErr error
		switch hdr.Type {
		case "wait_ms":
			if hdr.DurationMs > 0 {
				if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(hdr.DurationMs)*time.Millisecond) {
					stepErr = safety.ErrPausedByUser
				}
			}
			stepData = map[string]any{"waitedMs": hdr.DurationMs}
		case "tap_selector":
			stepData, stepErr = d.execute(ctx, sender, id, "tap", rawStep, nil)
		case "type_selector":
			stepData, stepErr = d.execute(ctx, sender, id, "type", rawStep, nil)
		case "hotkey":
			stepData, stepErr = d.execute(ctx, sender, id, "key", rawStep, nil)
		case "capture_series":
			stepData, stepErr = d.executeScreenshotEnhanced(ctx, sender, id, rawStep)
		case "if_visible", "if_not_visible":
			var br struct {
				Selector protocol.SelectorSpec `json:"selector"`
				Then     []json.RawMessage     `json:"then"`
				Else     []json.RawMessage     `json:"else"`
			}
			if err := json.Unmarshal(rawStep, &br); err != nil {
				stepErr = err
				break
			}
			_, _, rErr := d.resolveSelectorPoint(ctx, &br.Selector)
			visible := rErr == nil
			want := visible
			if hdr.Type == "if_not_visible" {
				want = !visible
			}
			subSteps := br.Else
			if want {
				subSteps = br.Then
			}
			if len(subSteps) > 0 {
				rawSub, _ := json.Marshal(map[string]any{"steps": subSteps, "finalObserve": false, "stopOnError": stopOnError})
				stepData, stepErr = d.executeWorkflow(ctx, sender, id, rawSub)
			} else {
				stepData = map[string]any{"matched": want, "skipped": true}
			}
		case "retry":
			var rt struct {
				Attempts int               `json:"attempts"`
				Steps    []json.RawMessage `json:"steps"`
			}
			if err := json.Unmarshal(rawStep, &rt); err != nil {
				stepErr = err
				break
			}
			if rt.Attempts <= 0 {
				rt.Attempts = 2
			}
			if rt.Attempts > 10 {
				rt.Attempts = 10
			}
			rawSub, _ := json.Marshal(map[string]any{"steps": rt.Steps, "finalObserve": false, "stopOnError": true})
			for att := 0; att < rt.Attempts; att++ {
				if d.Gate.IsPaused() {
					stepErr = safety.ErrPausedByUser
					break
				}
				stepData, stepErr = d.executeWorkflow(ctx, sender, id, rawSub)
				if stepErr == nil {
					break
				}
			}
		case "scroll_to":
			var sc struct {
				Selector   protocol.SelectorSpec `json:"selector"`
				Direction  string                `json:"direction"`
				MaxScrolls int                   `json:"maxScrolls"`
			}
			if err := json.Unmarshal(rawStep, &sc); err != nil {
				stepErr = err
				break
			}
			if sc.Direction == "" {
				sc.Direction = "down"
			}
			if sc.MaxScrolls <= 0 {
				sc.MaxScrolls = 8
			}
			found := false
			for s := 0; s <= sc.MaxScrolls; s++ {
				if _, _, rErr := d.resolveSelectorPoint(ctx, &sc.Selector); rErr == nil {
					found = true
					break
				}
				if s < sc.MaxScrolls {
					_ = d.Driver.Scroll(ctx, protocol.ScrollParams{Direction: sc.Direction, Amount: 4})
					d.Gate.AwaitDelayUnlessPaused(ctx, 120*time.Millisecond)
				}
			}
			if !found {
				stepErr = fmt.Errorf("%w: scroll_to did not find selector", protocol.CauseTargetNotFound)
			} else {
				stepData = map[string]any{"found": true}
			}
		case "dismiss_if":
			var dm struct {
				Selector protocol.SelectorSpec `json:"selector"`
			}
			if err := json.Unmarshal(rawStep, &dm); err != nil {
				stepErr = err
				break
			}
			if pt, _, rErr := d.resolveSelectorPoint(ctx, &dm.Selector); rErr == nil {
				stepErr = d.Driver.Tap(ctx, protocol.TapParams{X: pt.X, Y: pt.Y, DurationMs: 50})
				stepData = map[string]any{"dismissed": stepErr == nil}
			} else {
				stepData = map[string]any{"dismissed": false}
			}
		case "wait_stable":
			var ws struct {
				TimeoutMs int `json:"timeoutMs"`
			}
			_ = json.Unmarshal(rawStep, &ws)
			if ws.TimeoutMs <= 0 {
				ws.TimeoutMs = 2500
			}
			deadline := time.Now().Add(time.Duration(ws.TimeoutMs) * time.Millisecond)
			prevH := ""
			for time.Now().Before(deadline) {
				elems, aw, _ := d.Driver.DumpUITree(ctx, false)
				snap := buildCompactSnapshot(elems, aw, true, false, 200)
				if prevH != "" && snap.Hash == prevH {
					break
				}
				prevH = snap.Hash
				if !d.Gate.AwaitDelayUnlessPaused(ctx, 80*time.Millisecond) {
					stepErr = safety.ErrPausedByUser
					break
				}
			}
			stepData = map[string]any{"stableHash": prevH}
		case "burst_tap":
			var bt struct {
				X          int `json:"x"`
				Y          int `json:"y"`
				Count      int `json:"count"`
				IntervalMs int `json:"intervalMs"`
			}
			_ = json.Unmarshal(rawStep, &bt)
			if bt.Count <= 0 {
				bt.Count = 5
			}
			for k := 0; k < bt.Count; k++ {
				if d.Gate.IsPaused() {
					stepErr = safety.ErrPausedByUser
					break
				}
				_ = d.Driver.Tap(ctx, protocol.TapParams{X: bt.X, Y: bt.Y, DurationMs: 25})
				if bt.IntervalMs > 0 && k+1 < bt.Count {
					d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(bt.IntervalMs)*time.Millisecond)
				}
			}
			stepData = map[string]any{"taps": bt.Count}
		case "dismiss_keyboard":
			stepErr = d.Driver.KeyCombo(ctx, protocol.KeyParams{Key: "ESCAPE", Action: "press"})
			stepData = map[string]any{"dispatched": stepErr == nil}
		case "select_all_replace":
			stepData, stepErr = d.execute(ctx, sender, id, "type", rawStep, nil)
		case "type_batch":
			var tb struct {
				Items []string `json:"items"`
			}
			if err := json.Unmarshal(rawStep, &tb); err != nil {
				stepErr = err
				break
			}
			for _, item := range tb.Items {
				if d.Gate.IsPaused() {
					stepErr = safety.ErrPausedByUser
					break
				}
				rawT, _ := json.Marshal(map[string]any{"text": item})
				_, stepErr = d.execute(ctx, sender, id, "type", rawT, nil)
				if stepErr != nil {
					break
				}
			}
			stepData = map[string]any{"count": len(tb.Items)}
		case "assert_text", "assert_not_text":
			var at struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(rawStep, &at)
			elems, _, derr := d.Driver.DumpUITree(ctx, false)
			if derr != nil {
				stepErr = derr
				break
			}
			needle := strings.ToLower(at.Text)
			found := false
			for _, el := range elems {
				if strings.Contains(strings.ToLower(el.Text), needle) || strings.Contains(strings.ToLower(el.ContentDesc), needle) {
					found = true
					break
				}
			}
			if hdr.Type == "assert_text" && !found {
				stepErr = fmt.Errorf("%w: assert_text %q not found", protocol.CauseTargetNotFound, at.Text)
			} else if hdr.Type == "assert_not_text" && found {
				stepErr = fmt.Errorf("%w: assert_not_text %q still present", protocol.CauseInvalidPayload, at.Text)
			} else {
				stepData = map[string]any{"ok": true}
			}
		case "assert_changed":
			st := d.state()
			st.mu.Lock()
			prevSnap := st.lastObserve
			st.mu.Unlock()
			elems, aw, derr := d.Driver.DumpUITree(ctx, false)
			if derr != nil {
				stepErr = derr
				break
			}
			curr := buildCompactSnapshot(elems, aw, true, false, 200)
			if prevSnap != nil && curr.Hash == prevSnap.Hash {
				stepErr = fmt.Errorf("%w: assert_changed failed (hash unchanged)", protocol.CauseInvalidPayload)
			} else {
				stepData = map[string]any{"changed": true, "hash": curr.Hash}
			}
		default:
			stepData, stepErr = d.execute(ctx, sender, id, hdr.Type, rawStep, nil)
		}
		if stepErr != nil {
			if errors.Is(stepErr, safety.ErrPausedByUser) {
				return nil, safety.ErrPausedByUser
			}
			results = append(results, map[string]any{
				"index":    i,
				"type":     hdr.Type,
				"status":   "error",
				"ms":       time.Since(t0).Milliseconds(),
				"actionId": hdr.ActionID,
				"error":    map[string]any{"code": mapErrorCode(stepErr), "message": stepErr.Error()},
			})
			if stopOnError {
				stoppedAt = i
				break
			}
			continue
		}
		results = append(results, map[string]any{
			"index":    i,
			"type":     hdr.Type,
			"status":   "ok",
			"ms":       time.Since(t0).Milliseconds(),
			"actionId": hdr.ActionID,
			"data":     stepData,
		})
	}

	out := map[string]any{
		"completed": stoppedAt == nil,
		"stoppedAt": stoppedAt,
		"stepCount": len(results),
		"steps":     results,
	}
	if finalObserve && stoppedAt == nil {
		if obs, oerr := d.executeObserve(ctx, sender, id, json.RawMessage(`{"compact":true}`)); oerr == nil {
			out["finalObserve"] = obs
		}
	}
	if p.ActionID != "" {
		d.state().setAction(p.ActionID, "executed", out, nil)
	}
	return out, nil
}

func (d *Dispatcher) executeDraw(ctx context.Context, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseDraw(rawParams)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	dispatched := 0
	failed := 0
	var lastErr error
	for i := 0; i < len(p.Strokes); i += p.BatchSize {
		if d.Gate.IsPaused() {
			return nil, safety.ErrPausedByUser
		}
		end := i + p.BatchSize
		if end > len(p.Strokes) {
			end = len(p.Strokes)
		}
		for _, s := range p.Strokes[i:end] {
			if d.Gate.IsPaused() {
				return nil, safety.ErrPausedByUser
			}
			if len(s.Points) == 0 {
				continue
			}
			dur := s.DurationMs
			if dur <= 0 {
				dur = 45
			}
			if len(s.Points) == 1 {
				pt := s.Points[0]
				if len(pt) == 2 {
					if tErr := d.Driver.Tap(ctx, protocol.TapParams{X: pt[0], Y: pt[1], DurationMs: dur}); tErr != nil {
						if errors.Is(tErr, safety.ErrPausedByUser) || errors.Is(tErr, context.Canceled) || errors.Is(tErr, context.DeadlineExceeded) {
							return nil, tErr
						}
						failed++
						lastErr = tErr
						continue
					}
					dispatched++
				}
				continue
			}
			gPts := make([][2]float64, 0, len(s.Points))
			for _, pt := range s.Points {
				if len(pt) == 2 {
					gPts = append(gPts, [2]float64{float64(pt[0]), float64(pt[1])})
				}
			}
			if len(gPts) >= 2 {
				stroke := protocol.GestureStroke{
					Points:     gPts,
					StartMs:    0,
					DurationMs: dur,
				}
				if gErr := d.Driver.Gesture(ctx, protocol.GestureParams{Strokes: []protocol.GestureStroke{stroke}}); gErr != nil {
					if errors.Is(gErr, safety.ErrPausedByUser) || errors.Is(gErr, context.Canceled) || errors.Is(gErr, context.DeadlineExceeded) {
						return nil, gErr
					}
					// Fallback to Swipe from start to end on drivers without full polyline gesture
					if sErr := d.Driver.Swipe(ctx, protocol.SwipeParams{
						X1: int(gPts[0][0]), Y1: int(gPts[0][1]),
						X2: int(gPts[len(gPts)-1][0]), Y2: int(gPts[len(gPts)-1][1]),
						DurationMs: dur,
					}); sErr != nil {
						if errors.Is(sErr, safety.ErrPausedByUser) || errors.Is(sErr, context.Canceled) || errors.Is(sErr, context.DeadlineExceeded) {
							return nil, sErr
						}
						failed++
						lastErr = sErr
						continue
					}
				}
				dispatched++
			}
		}
		if p.GapMs > 0 && end < len(p.Strokes) {
			if !d.Gate.AwaitDelayUnlessPaused(ctx, time.Duration(p.GapMs)*time.Millisecond) {
				return nil, safety.ErrPausedByUser
			}
		}
	}
	if dispatched == 0 && lastErr != nil {
		return nil, lastErr
	}
	res := map[string]any{
		"dispatched": dispatched,
		"elapsedMs":  time.Since(start).Milliseconds(),
	}
	if failed > 0 {
		res["failed"] = failed
	}
	return res, nil
}

func (d *Dispatcher) executeRegionHash(ctx context.Context, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseRegionHash(rawParams)
	if err != nil {
		return nil, err
	}
	capRes, err := d.Driver.CaptureScreenshotPNG(ctx, "auto")
	if err != nil {
		return nil, err
	}
	src, err := png.Decode(bytes.NewReader(capRes.PngBytes))
	if err != nil {
		return nil, err
	}
	bounds := src.Bounds()
	sub := image.Rect(bounds.Min.X+p.X, bounds.Min.Y+p.Y, bounds.Min.X+p.X+p.W, bounds.Min.Y+p.Y+p.H).Intersect(bounds)
	if sub.Empty() {
		return nil, fmt.Errorf("%w: region (%d,%d,%dx%d) outside screen bounds", protocol.CauseInvalidPayload, p.X, p.Y, p.W, p.H)
	}
	hasher := sha1.New()
	var sumLuma uint64
	var samples uint64
	// Fast strided sampling over crop box for ultra-low CPU overhead
	stepX := max(1, sub.Dx()/64)
	stepY := max(1, sub.Dy()/64)
	var px [4]byte
	for y := sub.Min.Y; y < sub.Max.Y; y += stepY {
		for x := sub.Min.X; x < sub.Max.X; x += stepX {
			r, g, b, a := src.At(x, y).RGBA()
			px[0] = byte(r >> 8)
			px[1] = byte(g >> 8)
			px[2] = byte(b >> 8)
			px[3] = byte(a >> 8)
			hasher.Write(px[:])
			sumLuma += uint64(px[0])*299 + uint64(px[1])*587 + uint64(px[2])*114
			samples++
		}
	}
	hash := hex.EncodeToString(hasher.Sum(nil))[:16]
	meanLuma := 0.0
	if samples > 0 {
		meanLuma = float64(sumLuma) / float64(samples*1000)
	}
	res := map[string]any{
		"hash":     hash,
		"width":    sub.Dx(),
		"height":   sub.Dy(),
		"samples":  samples,
		"meanLuma": meanLuma,
	}
	if p.PrevHash != "" {
		res["changed"] = hash != p.PrevHash
	}
	return res, nil
}

func (d *Dispatcher) executeFillForm(ctx context.Context, sender BinarySender, id string, rawParams json.RawMessage) (any, error) {
	p, err := protocol.ParseFillForm(rawParams)
	if err != nil {
		return nil, err
	}
	filled := 0
	for _, field := range p.Fields {
		if d.Gate.IsPaused() {
			return nil, safety.ErrPausedByUser
		}
		rawType, _ := json.Marshal(map[string]any{
			"selector": field.Selector,
			"text":     field.Text,
			"clear":    field.Clear,
		})
		if _, terr := d.execute(ctx, sender, id, "type", rawType, nil); terr != nil {
			return nil, terr
		}
		filled++
	}
	if p.Submit {
		if p.SubmitSelector != nil {
			pt, _, rerr := d.resolveSelectorPoint(ctx, p.SubmitSelector)
			if rerr != nil {
				return nil, rerr
			}
			if terr := d.Driver.Tap(ctx, protocol.TapParams{X: pt.X, Y: pt.Y, DurationMs: 50}); terr != nil {
				return nil, terr
			}
		} else {
			if kerr := d.Driver.KeyCombo(ctx, protocol.KeyParams{Key: "ENTER", Action: "press"}); kerr != nil {
				return nil, kerr
			}
		}
	}
	return map[string]any{"filled": filled, "submitted": p.Submit}, nil
}
