//go:build windows

package platform

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"math/rand"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"github.com/Codeleafly/OmniPilot/desktop/internal/human"
	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
)

var (
	modUser32   = syscall.NewLazyDLL("user32.dll")
	modGdi32    = syscall.NewLazyDLL("gdi32.dll")
	modKernel32 = syscall.NewLazyDLL("kernel32.dll")
	modShell32  = syscall.NewLazyDLL("shell32.dll")
	modShcore   = syscall.NewLazyDLL("shcore.dll")

	procSetProcessDpiAwarenessContext = modUser32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware            = modUser32.NewProc("SetProcessDPIAware")
	procSetProcessDpiAwareness        = modShcore.NewProc("SetProcessDpiAwareness")
	procGetSystemMetrics              = modUser32.NewProc("GetSystemMetrics")
	procGetDC                         = modUser32.NewProc("GetDC")
	procReleaseDC                     = modUser32.NewProc("ReleaseDC")
	procGetDeviceCaps                 = modGdi32.NewProc("GetDeviceCaps")
	procCreateCompatibleDC            = modGdi32.NewProc("CreateCompatibleDC")
	procCreateCompatibleBitmap        = modGdi32.NewProc("CreateCompatibleBitmap")
	procSelectObject                  = modGdi32.NewProc("SelectObject")
	procBitBlt                        = modGdi32.NewProc("BitBlt")
	procGetDIBits                     = modGdi32.NewProc("GetDIBits")
	procDeleteObject                  = modGdi32.NewProc("DeleteObject")
	procDeleteDC                      = modGdi32.NewProc("DeleteDC")
	procSendInput                     = modUser32.NewProc("SendInput")
	procGetCursorPos                  = modUser32.NewProc("GetCursorPos")
	procGetForegroundWindow           = modUser32.NewProc("GetForegroundWindow")
	procGetWindowTextW                = modUser32.NewProc("GetWindowTextW")
	procGetWindowTextLengthW          = modUser32.NewProc("GetWindowTextLengthW")
	procGetClassNameW                 = modUser32.NewProc("GetClassNameW")
	procGetWindowRect                 = modUser32.NewProc("GetWindowRect")
	procIsWindowVisible               = modUser32.NewProc("IsWindowVisible")
	procIsIconic                      = modUser32.NewProc("IsIconic")
	procEnumWindows                   = modUser32.NewProc("EnumWindows")
	procEnumChildWindows              = modUser32.NewProc("EnumChildWindows")
	procGetWindowThreadProcessId      = modUser32.NewProc("GetWindowThreadProcessId")
	procShowWindow                    = modUser32.NewProc("ShowWindow")
	procSetForegroundWindow           = modUser32.NewProc("SetForegroundWindow")
	procBringWindowToTop              = modUser32.NewProc("BringWindowToTop")
	procAttachThreadInput             = modUser32.NewProc("AttachThreadInput")
	procGetCurrentThreadId            = modKernel32.NewProc("GetCurrentThreadId")
	procOpenClipboard                 = modUser32.NewProc("OpenClipboard")
	procCloseClipboard                = modUser32.NewProc("CloseClipboard")
	procEmptyClipboard                = modUser32.NewProc("EmptyClipboard")
	procGetClipboardData              = modUser32.NewProc("GetClipboardData")
	procSetClipboardData              = modUser32.NewProc("SetClipboardData")
	procGlobalAlloc                   = modKernel32.NewProc("GlobalAlloc")
	procGlobalLock                    = modKernel32.NewProc("GlobalLock")
	procGlobalUnlock                  = modKernel32.NewProc("GlobalUnlock")
	procGlobalFree                    = modKernel32.NewProc("GlobalFree")
	procGlobalSize                    = modKernel32.NewProc("GlobalSize")
	procRtlMoveMemory                 = modKernel32.NewProc("RtlMoveMemory")
	procShellExecuteW                 = modShell32.NewProc("ShellExecuteW")
	procMessageBoxW                   = modUser32.NewProc("MessageBoxW")
	procRegisterHotKey                = modUser32.NewProc("RegisterHotKey")
	procUnregisterHotKey              = modUser32.NewProc("UnregisterHotKey")
	procGetMessageW                   = modUser32.NewProc("GetMessageW")
	procPeekMessageW                  = modUser32.NewProc("PeekMessageW")
	procPostThreadMessageW            = modUser32.NewProc("PostThreadMessageW")
	procInitializeTouchInjection      = modUser32.NewProc("InitializeTouchInjection")
	procInjectTouchInput              = modUser32.NewProc("InjectTouchInput")
)

const (
	smXVirtualScreen  = 76
	smYVirtualScreen  = 77
	smCxVirtualScreen = 78
	smCyVirtualScreen = 79
	smCxScreen        = 0
	smCyScreen        = 1
	logPixelsX        = 88
	srcCopy           = 0x00CC0020
	captureBlt        = 0x40000000
	dibRgbColors      = 0
	biRgb             = 0

	inputMouse    = 0
	inputKeyboard = 1

	mouseEventfMove        = 0x0001
	mouseEventfLeftDown    = 0x0002
	mouseEventfLeftUp      = 0x0004
	mouseEventfRightDown   = 0x0008
	mouseEventfRightUp     = 0x0010
	mouseEventfMiddleDown  = 0x0020
	mouseEventfMiddleUp    = 0x0040
	mouseEventfWheel       = 0x0800
	mouseEventfHWheel      = 0x1000
	mouseEventfVirtualDesk = 0x4000
	mouseEventfAbsolute    = 0x8000

	keyEventfExtendedKey = 0x0001
	keyEventfKeyUp       = 0x0002
	keyEventfUnicode     = 0x0004

	cfUnicodeText = 13
	gmemMoveable  = 0x0002
	swRestore     = 9
	swShow        = 5

	mbYesNo         = 0x00000004
	mbIconWarning   = 0x00000030
	mbSystemModal   = 0x00001000
	mbSetForeground = 0x00010000
	mbTopMost       = 0x00040000
	idYes           = 6

	modAlt     = 0x0001
	modControl = 0x0002
	wmHotKey   = 0x0312
	wmQuit     = 0x0012

	ptTouch               = 2
	pointerFlagInRange    = 0x00000002
	pointerFlagInContact  = 0x00000004
	pointerFlagDown       = 0x00010000
	pointerFlagUpdate     = 0x00020000
	pointerFlagUp         = 0x00040000
	touchMaskContactArea  = 0x0001
	touchMaskOrientation  = 0x0002
	touchMaskPressure     = 0x0004
)

type winPoint struct {
	X int32
	Y int32
}

type winRect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type winBitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type winMouseInput struct {
	Dx          int32
	Dy          int32
	MouseData   uint32
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
}

type winKeybdInput struct {
	WVk         uint16
	WScan       uint16
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
}

type winInput struct {
	Type uint32
	Mi   winMouseInput
}

type winPointerInfo struct {
	PointerType           uint32
	PointerID             uint32
	FrameID               uint32
	PointerFlags          uint32
	SourceDevice          uintptr
	HwndTarget            uintptr
	PtPixelLocation       winPoint
	PtHimetricLocation    winPoint
	PtPixelLocationRaw    winPoint
	PtHimetricLocationRaw winPoint
	DwTime                uint32
	HistoryCount          uint32
	InputData             int32
	DwKeyStates           uint32
	PerformanceCount      uint64
	ButtonChangeType      int32
}

type winPointerTouchInfo struct {
	PointerInfo winPointerInfo
	TouchFlags  uint32
	TouchMask   uint32
	RcContact   winRect
	RcContactRaw winRect
	Orientation uint32
	Pressure    uint32
}

type WindowsDriver struct {
	mu          sync.Mutex
	rng         *rand.Rand
	touchInited bool
	touchOK     bool
}

func NewDriver() Driver {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
	neg4 := ^uintptr(3)
	r, _, _ := procSetProcessDpiAwarenessContext.Call(neg4)
	if r == 0 {
		if procSetProcessDpiAwareness.Find() == nil {
			_, _, _ = procSetProcessDpiAwareness.Call(2)
		} else {
			_, _, _ = procSetProcessDPIAware.Call()
		}
	}
	return &WindowsDriver{
		rng: rand.New(rand.NewSource(time.Now().UnixNano())),
	}
}

func (d *WindowsDriver) Platform() string  { return "windows" }
func (d *WindowsDriver) OsVersion() string { return "Windows" }

func copyMemory(dst unsafe.Pointer, src uintptr, size uintptr) {
	if size == 0 || src == 0 || dst == nil {
		return
	}
	_, _, _ = procRtlMoveMemory.Call(uintptr(dst), src, size)
}

var (
	winEnumOnce sync.Once
	winEnumCB   uintptr
	winEnumMu   sync.Mutex
	winEnumSeq  uintptr
	winEnumMap  = make(map[uintptr]func(hwnd uintptr) bool)
)

func getWinEnumCallback() uintptr {
	winEnumOnce.Do(func() {
		winEnumCB = syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
			winEnumMu.Lock()
			fn := winEnumMap[lparam]
			winEnumMu.Unlock()
			if fn != nil && !fn(hwnd) {
				return 0
			}
			return 1
		})
	})
	return winEnumCB
}

func enumWindowsWith(proc *syscall.LazyProc, withParent bool, parent uintptr, fn func(hwnd uintptr) bool) {
	cb := getWinEnumCallback()
	winEnumMu.Lock()
	winEnumSeq++
	if winEnumSeq == 0 {
		winEnumSeq++
	}
	token := winEnumSeq
	winEnumMap[token] = fn
	winEnumMu.Unlock()
	defer func() {
		winEnumMu.Lock()
		delete(winEnumMap, token)
		winEnumMu.Unlock()
	}()
	if withParent {
		_, _, _ = proc.Call(parent, cb, token)
	} else {
		_, _, _ = proc.Call(cb, token)
	}
}
func (d *WindowsDriver) Capabilities() []string {
	return []string{
		"screenshot", "ui_tree", "tap", "click", "move", "scroll", "swipe",
		"pinch", "multi_tap", "two_finger_swipe", "rotate", "joystick", "gesture",
		"combo", "draw", "region_hash", "fill_form", "type", "key", "hotkey",
		"launch", "open_url", "windows", "clipboard", "files", "audio", "shell",
		"observe", "wait_for", "workflow", "action_status", "screen_keep_awake",
	}
}

func (d *WindowsDriver) Permissions(shellAllowed bool) protocol.PermissionsState {
	return protocol.PermissionsState{
		Accessibility:   true,
		MediaProjection: true,
		Storage:         true,
		AudioRecord:     true,
		Notification:    true,
		ShellAllowed:    shellAllowed,
	}
}

func (d *WindowsDriver) GetScreenInfo() (protocol.ScreenInfo, error) {
	w, _, _ := procGetSystemMetrics.Call(uintptr(smCxScreen))
	h, _, _ := procGetSystemMetrics.Call(uintptr(smCyScreen))
	if w == 0 || h == 0 {
		w, _, _ = procGetSystemMetrics.Call(uintptr(smCxVirtualScreen))
		h, _, _ = procGetSystemMetrics.Call(uintptr(smCyVirtualScreen))
	}
	dpi := 96
	hdc, _, _ := procGetDC.Call(0)
	if hdc != 0 {
		v, _, _ := procGetDeviceCaps.Call(hdc, uintptr(logPixelsX))
		if v > 0 {
			dpi = int(v)
		}
		_, _, _ = procReleaseDC.Call(0, hdc)
	}
	return protocol.ScreenInfo{
		Width:      int(w),
		Height:     int(h),
		DensityDpi: dpi,
		Rotation:   0,
	}, nil
}

func (d *WindowsDriver) ActiveWindowTitle() string {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return ""
	}
	return getWindowTitle(hwnd)
}

func getWindowTitle(hwnd uintptr) string {
	n, _, _ := procGetWindowTextLengthW.Call(hwnd)
	if n == 0 || n > 4096 {
		return ""
	}
	buf := make([]uint16, n+1)
	got, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if got == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:got])
}

func getWindowClass(hwnd uintptr) string {
	buf := make([]uint16, 256)
	got, _, _ := procGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if got == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:got])
}

func (d *WindowsDriver) CaptureScreenshotPNG(ctx context.Context, method string) (protocol.CapturedScreen, error) {
	screen, err := d.GetScreenInfo()
	if err != nil {
		return protocol.CapturedScreen{}, err
	}
	w, h := screen.Width, screen.Height
	if w <= 0 || h <= 0 {
		return protocol.CapturedScreen{}, errors.New("invalid desktop screen dimensions")
	}

	hdcScreen, _, _ := procGetDC.Call(0)
	if hdcScreen == 0 {
		return protocol.CapturedScreen{}, errors.New("GetDC(0) failed")
	}
	defer procReleaseDC.Call(0, hdcScreen)

	hdcMem, _, _ := procCreateCompatibleDC.Call(hdcScreen)
	if hdcMem == 0 {
		return protocol.CapturedScreen{}, errors.New("CreateCompatibleDC failed")
	}
	defer procDeleteDC.Call(hdcMem)

	hbmp, _, _ := procCreateCompatibleBitmap.Call(hdcScreen, uintptr(w), uintptr(h))
	if hbmp == 0 {
		return protocol.CapturedScreen{}, errors.New("CreateCompatibleBitmap failed")
	}
	defer procDeleteObject.Call(hbmp)

	oldObj, _, _ := procSelectObject.Call(hdcMem, hbmp)
	defer procSelectObject.Call(hdcMem, oldObj)

	ok, _, _ := procBitBlt.Call(hdcMem, 0, 0, uintptr(w), uintptr(h), hdcScreen, 0, 0, uintptr(srcCopy|captureBlt))
	if ok == 0 {
		return protocol.CapturedScreen{}, errors.New("BitBlt screenshot capture failed")
	}

	bmi := winBitmapInfoHeader{
		BiSize:        uint32(unsafe.Sizeof(winBitmapInfoHeader{})),
		BiWidth:       int32(w),
		BiHeight:      -int32(h), // top-down DIB
		BiPlanes:      1,
		BiBitCount:    32,
		BiCompression: biRgb,
	}
	pix := make([]byte, w*h*4)
	lines, _, _ := procGetDIBits.Call(
		hdcMem,
		hbmp,
		0,
		uintptr(h),
		uintptr(unsafe.Pointer(&pix[0])),
		uintptr(unsafe.Pointer(&bmi)),
		uintptr(dibRgbColors),
	)
	if lines == 0 {
		return protocol.CapturedScreen{}, errors.New("GetDIBits failed")
	}

	// Convert BGRA -> RGBA in-place for standard image.NRGBA
	for i := 0; i+3 < len(pix); i += 4 {
		pix[i], pix[i+2] = pix[i+2], pix[i]
		pix[i+3] = 255
	}
	img := &image.NRGBA{
		Pix:    pix,
		Stride: w * 4,
		Rect:   image.Rect(0, 0, w, h),
	}
	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return protocol.CapturedScreen{}, err
	}

	return protocol.CapturedScreen{
		PngBytes:     out.Bytes(),
		Method:       "desktop",
		Screen:       screen,
		ActiveWindow: d.ActiveWindowTitle(),
	}, nil
}

func (d *WindowsDriver) virtualScreenBounds() (vx, vy, vw, vh int) {
	x, _, _ := procGetSystemMetrics.Call(uintptr(smXVirtualScreen))
	y, _, _ := procGetSystemMetrics.Call(uintptr(smYVirtualScreen))
	w, _, _ := procGetSystemMetrics.Call(uintptr(smCxVirtualScreen))
	h, _, _ := procGetSystemMetrics.Call(uintptr(smCyVirtualScreen))
	vx = int(int32(x))
	vy = int(int32(y))
	vw = int(w)
	vh = int(h)
	if vw <= 1 || vh <= 1 {
		s, _ := d.GetScreenInfo()
		return 0, 0, max(2, s.Width), max(2, s.Height)
	}
	return vx, vy, vw, vh
}

func (d *WindowsDriver) toAbsoluteMouse(x, y float64) (int32, int32) {
	vx, vy, vw, vh := d.virtualScreenBounds()
	normX := ((x - float64(vx)) * 65535.0) / float64(max(1, vw-1))
	normY := ((y - float64(vy)) * 65535.0) / float64(max(1, vh-1))
	return int32(math.Round(human.Clamp(normX, 0, 65535))), int32(math.Round(human.Clamp(normY, 0, 65535)))
}

func sendMouseInput(dx, dy int32, mouseData uint32, flags uint32) error {
	ev := winInput{
		Type: inputMouse,
		Mi: winMouseInput{
			Dx:        dx,
			Dy:        dy,
			MouseData: mouseData,
			DwFlags:   flags,
		},
	}
	sent, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&ev)), unsafe.Sizeof(ev))
	if sent == 0 {
		return fmt.Errorf("SendInput mouse failed: %w", err)
	}
	return nil
}

func sendKeybdInput(vk uint16, scan uint16, flags uint32) error {
	var ev winInput
	ev.Type = inputKeyboard
	ki := (*winKeybdInput)(unsafe.Pointer(&ev.Mi))
	ki.WVk = vk
	ki.WScan = scan
	ki.DwFlags = flags
	sent, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&ev)), unsafe.Sizeof(ev))
	if sent == 0 {
		return fmt.Errorf("SendInput keyboard failed: %w", err)
	}
	return nil
}

func currentCursorPos(fallback human.Vec2) human.Vec2 {
	var pt winPoint
	ok, _, _ := procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	if ok == 0 {
		return fallback
	}
	return human.Vec2{X: float64(pt.X), Y: float64(pt.Y)}
}

func (d *WindowsDriver) moveAbsolute(pt human.Vec2) error {
	ax, ay := d.toAbsoluteMouse(pt.X, pt.Y)
	return sendMouseInput(ax, ay, 0, mouseEventfMove|mouseEventfAbsolute|mouseEventfVirtualDesk)
}

func (d *WindowsDriver) movePath(ctx context.Context, pts []human.Vec2, stepDurs []time.Duration) error {
	if len(pts) == 0 {
		return nil
	}
	if len(pts) == 1 || len(stepDurs) == 0 {
		return d.moveAbsolute(pts[len(pts)-1])
	}
	for i, pt := range pts {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := d.moveAbsolute(pt); err != nil {
			return err
		}
		if i < len(pts)-1 && i < len(stepDurs) && stepDurs[i] > 0 {
			if err := sleepCtx(ctx, stepDurs[i]); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d *WindowsDriver) Tap(ctx context.Context, p protocol.TapParams) error {
	return d.Click(ctx, protocol.ClickParams{
		X:          p.X,
		Y:          p.Y,
		Button:     "left",
		Clicks:     1,
		DurationMs: p.DurationMs,
		Human:      p.Human,
		Jitter:     p.Jitter,
	})
}

func (d *WindowsDriver) Click(ctx context.Context, p protocol.ClickParams) error {
	s, _ := d.GetScreenInfo()
	d.mu.Lock()
	jitter := human.EffectiveJitter(p.Human, p.Jitter, 4)
	target := human.JitterPoint(float64(p.X), float64(p.Y), jitter, max(1, s.Width), max(1, s.Height), d.rng)
	dur := human.HumanDuration(p.DurationMs, p.Human, d.rng)
	start := currentCursorPos(target)
	var movePts []human.Vec2
	var moveDurs []time.Duration
	if p.Human {
		movePts = human.ComputeMoveTrajectory(start, target, nil, true, max(1, s.Width), max(1, s.Height), 12, d.rng)
		moveDurs = human.ComputeMoveStepDurations(len(movePts)-1, min(140, max(40, dur)), true, d.rng)
	}
	d.mu.Unlock()

	if len(movePts) > 1 {
		if err := d.movePath(ctx, movePts, moveDurs); err != nil {
			return err
		}
	} else {
		if err := d.moveAbsolute(target); err != nil {
			return err
		}
	}

	var downFlag, upFlag uint32
	switch p.Button {
	case "right":
		downFlag, upFlag = mouseEventfRightDown, mouseEventfRightUp
	case "middle":
		downFlag, upFlag = mouseEventfMiddleDown, mouseEventfMiddleUp
	default:
		downFlag, upFlag = mouseEventfLeftDown, mouseEventfLeftUp
	}

	ax, ay := d.toAbsoluteMouse(target.X, target.Y)
	for i := 0; i < max(1, p.Clicks); i++ {
		if err := sendMouseInput(ax, ay, 0, downFlag|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
			return err
		}
		if err := sleepCtx(ctx, time.Duration(dur)*time.Millisecond); err != nil {
			_ = sendMouseInput(ax, ay, 0, upFlag|mouseEventfAbsolute|mouseEventfVirtualDesk)
			return err
		}
		if err := sendMouseInput(ax, ay, 0, upFlag|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
			return err
		}
		if i < p.Clicks-1 {
			if err := sleepCtx(ctx, 65*time.Millisecond); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d *WindowsDriver) Move(ctx context.Context, p protocol.MoveParams) error {
	s, _ := d.GetScreenInfo()
	w, h := max(1, s.Width), max(1, s.Height)

	d.mu.Lock()
	jitter := human.EffectiveJitter(p.Human, p.Jitter, 3)
	dur := human.HumanDuration(max(1, p.DurationMs), p.Human, d.rng)
	if p.DurationMs == 0 {
		dur = 0
	}
	var path []human.Vec2
	if p.X != nil && p.Y != nil {
		end := human.JitterPoint(float64(*p.X), float64(*p.Y), jitter, w, h, d.rng)
		start := currentCursorPos(end)
		steps := max(8, min(64, dur/12))
		path = human.ComputeMoveTrajectory(start, end, p.Curve, p.Human, w, h, steps, d.rng)
	} else {
		raw := make([]human.Vec2, 0, len(p.Waypoints)+1)
		first := human.JitterPoint(p.Waypoints[0][0], p.Waypoints[0][1], jitter, w, h, d.rng)
		raw = append(raw, currentCursorPos(first))
		for _, wp := range p.Waypoints {
			raw = append(raw, human.JitterPoint(wp[0], wp[1], jitter, w, h, d.rng))
		}
		path = human.SampleCatmullRom(raw, 6, w, h)
	}
	stepDurs := human.ComputeMoveStepDurations(max(0, len(path)-1), dur, p.Human, d.rng)
	d.mu.Unlock()

	return d.movePath(ctx, path, stepDurs)
}

func (d *WindowsDriver) Scroll(ctx context.Context, p protocol.ScrollParams) error {
	if p.X != nil && p.Y != nil {
		s, _ := d.GetScreenInfo()
		w, h := max(1, s.Width), max(1, s.Height)
		d.mu.Lock()
		target := human.JitterPoint(float64(*p.X), float64(*p.Y), human.EffectiveJitter(p.Human, 0, 4), w, h, d.rng)
		d.mu.Unlock()
		if err := d.moveAbsolute(target); err != nil {
			return err
		}
	}
	dx, dy := 0, 0
	if p.Dx != nil {
		dx = *p.Dx
	}
	if p.Dy != nil {
		dy = *p.Dy
	}
	switch p.Direction {
	case "up":
		dy = -max(1, p.Amount)
	case "down":
		dy = max(1, p.Amount)
	case "left":
		dx = -max(1, p.Amount)
	case "right":
		dx = max(1, p.Amount)
	}

	steps := max(absInt(dy), absInt(dx))
	if steps == 0 {
		return nil
	}
	var stepDurs []time.Duration
	if steps > 1 && (p.DurationMs > 0 || p.Human) {
		d.mu.Lock()
		dur := 0
		if p.DurationMs > 0 {
			dur = human.HumanDuration(p.DurationMs, p.Human, d.rng)
		}
		stepDurs = human.ComputeScrollStepDurations(steps-1, dur, p.Human, d.rng)
		d.mu.Unlock()
	}

	remY := dy
	remX := dx
	for i := 0; i < steps; i++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if remY != 0 {
			// Win32 WHEEL_DELTA (+120) scrolls UP; negative (-120) scrolls DOWN
			delta := int32(-120)
			if remY < 0 {
				delta = 120
				remY++
			} else {
				remY--
			}
			if err := sendMouseInput(0, 0, uint32(delta), mouseEventfWheel); err != nil {
				return err
			}
		}
		if remX != 0 {
			delta := int32(120)
			if remX < 0 {
				delta = -120
				remX++
			} else {
				remX--
			}
			if err := sendMouseInput(0, 0, uint32(delta), mouseEventfHWheel); err != nil {
				return err
			}
		}
		if i < len(stepDurs) && stepDurs[i] > 0 {
			if err := sleepCtx(ctx, stepDurs[i]); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d *WindowsDriver) Swipe(ctx context.Context, p protocol.SwipeParams) error {
	s, _ := d.GetScreenInfo()
	w, h := max(1, s.Width), max(1, s.Height)

	d.mu.Lock()
	jitter := human.EffectiveJitter(p.Human, p.Jitter, 4)
	start := human.JitterPoint(float64(p.X1), float64(p.Y1), jitter, w, h, d.rng)
	end := human.JitterPoint(float64(p.X2), float64(p.Y2), jitter, w, h, d.rng)
	dur := human.HumanDuration(p.DurationMs, p.Human, d.rng)
	steps := max(10, min(64, dur/12))
	pts := human.ComputeMoveTrajectory(start, end, p.Curve, p.Human, w, h, steps, d.rng)
	stepDurs := human.ComputeMoveStepDurations(max(0, len(pts)-2), dur, p.Human, d.rng)
	var holdStartMs, holdEndMs int
	if p.HoldStartMs > 0 {
		holdStartMs = human.HumanDuration(p.HoldStartMs, p.Human, d.rng)
	}
	if p.HoldEndMs > 0 {
		holdEndMs = human.HumanDuration(p.HoldEndMs, p.Human, d.rng)
	}
	d.mu.Unlock()

	if err := d.moveAbsolute(pts[0]); err != nil {
		return err
	}
	ax, ay := d.toAbsoluteMouse(pts[0].X, pts[0].Y)
	if err := sendMouseInput(ax, ay, 0, mouseEventfLeftDown|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
		return err
	}
	last := pts[len(pts)-1]
	defer func() {
		lx, ly := d.toAbsoluteMouse(last.X, last.Y)
		_ = sendMouseInput(lx, ly, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
	}()
	if holdStartMs > 0 {
		if err := sleepCtx(ctx, time.Duration(holdStartMs)*time.Millisecond); err != nil {
			return err
		}
	}
	if err := d.movePath(ctx, pts[1:], stepDurs); err != nil {
		return err
	}
	if holdEndMs > 0 {
		return sleepCtx(ctx, time.Duration(holdEndMs)*time.Millisecond)
	}
	return nil
}

func (d *WindowsDriver) ensureTouchInjection() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.touchInited {
		return d.touchOK
	}
	d.touchInited = true
	if procInitializeTouchInjection.Find() != nil || procInjectTouchInput.Find() != nil {
		d.touchOK = false
		return false
	}
	ok, _, _ := procInitializeTouchInjection.Call(10, 1) // TOUCH_FEEDBACK_DEFAULT
	d.touchOK = ok != 0
	return d.touchOK
}

func makeTouchContact(id uint32, x, y int32, flags uint32) winPointerTouchInfo {
	return winPointerTouchInfo{
		PointerInfo: winPointerInfo{
			PointerType:  ptTouch,
			PointerID:    id,
			PointerFlags: flags,
			PtPixelLocation: winPoint{
				X: x,
				Y: y,
			},
		},
		TouchFlags: 0,
		TouchMask:  touchMaskContactArea | touchMaskOrientation | touchMaskPressure,
		RcContact: winRect{
			Left:   x - 2,
			Top:    y - 2,
			Right:  x + 2,
			Bottom: y + 2,
		},
		Orientation: 90,
		Pressure:    512,
	}
}

func injectTouches(contacts []winPointerTouchInfo) bool {
	if len(contacts) == 0 {
		return true
	}
	ok, _, _ := procInjectTouchInput.Call(uintptr(len(contacts)), uintptr(unsafe.Pointer(&contacts[0])))
	return ok != 0
}

func (d *WindowsDriver) Pinch(ctx context.Context, p protocol.PinchParams) error {
	s, _ := d.GetScreenInfo()
	w, h := max(1, s.Width), max(1, s.Height)

	d.mu.Lock()
	center := human.JitterPoint(float64(p.X), float64(p.Y), human.EffectiveJitter(p.Human, 0, 4), w, h, d.rng)
	dur := human.HumanDuration(p.DurationMs, p.Human, d.rng)
	spread := float64(p.Spread)
	if p.Human {
		spread *= 0.90 + d.rng.Float64()*0.20
	}
	steps := max(8, min(32, dur/16))
	stepDurs := human.ComputeMoveStepDurations(steps, dur, p.Human, d.rng)
	var diagDrift float64
	if p.Human {
		diagDrift = (d.rng.Float64()*2 - 1) * 8.0
	}
	d.mu.Unlock()

	if d.ensureTouchInjection() {
		halfDiag := (spread / 2.0) / math.Sqrt2
		var startHalf, endHalf float64
		if p.Scale > 1.0 {
			endHalf = max(24.0, halfDiag)
			startHalf = min(endHalf-4.0, max(10.0, endHalf/p.Scale))
		} else if p.Scale < 1.0 {
			startHalf = max(24.0, halfDiag)
			endHalf = min(startHalf-4.0, max(10.0, startHalf*p.Scale))
		} else {
			startHalf, endHalf = max(20.0, halfDiag), max(20.0, halfDiag)
		}
		touchesDown := false
		var lastX1, lastY1, lastX2, lastY2 int32
		releaseTouches := func() {
			if touchesDown {
				touchesDown = false
				injectTouches([]winPointerTouchInfo{
					makeTouchContact(0, lastX1, lastY1, pointerFlagUp),
					makeTouchContact(1, lastX2, lastY2, pointerFlagUp),
				})
			}
		}
		defer releaseTouches()
		for i := 0; i <= steps; i++ {
			rawT := float64(i) / float64(steps)
			t := rawT
			if p.Human {
				t = human.EaseInOutCubic(rawT)
			}
			half := startHalf + (endHalf-startHalf)*t
			bow := diagDrift * math.Sin(math.Pi*rawT)
			p1 := human.ClampVec(center.X-half+bow, center.Y-half-bow, w, h)
			p2 := human.ClampVec(center.X+half-bow, center.Y+half+bow, w, h)
			x1, y1 := int32(math.Round(p1.X)), int32(math.Round(p1.Y))
			x2, y2 := int32(math.Round(p2.X)), int32(math.Round(p2.Y))
			lastX1, lastY1, lastX2, lastY2 = x1, y1, x2, y2
			flags := uint32(pointerFlagInRange | pointerFlagInContact | pointerFlagUpdate)
			if i == 0 {
				flags = pointerFlagInRange | pointerFlagInContact | pointerFlagDown
			}
			if !injectTouches([]winPointerTouchInfo{makeTouchContact(0, x1, y1, flags), makeTouchContact(1, x2, y2, flags)}) {
				break
			}
			touchesDown = true
			if i < steps {
				waitDur := time.Duration(dur) * time.Millisecond / time.Duration(steps)
				if i < len(stepDurs) {
					waitDur = stepDurs[i]
				}
				if err := sleepCtx(ctx, waitDur); err != nil {
					releaseTouches()
					return err
				}
			} else {
				releaseTouches()
				return nil
			}
		}
	}

	// Reliable Ctrl + MouseWheel fallback on non-touch Windows desktops
	_ = d.moveAbsolute(center)
	ticks := int(math.Round(math.Abs(p.Scale-1.0) * 4))
	if ticks < 1 {
		ticks = 1
	}
	if ticks > 12 {
		ticks = 12
	}
	dir := "up"
	if p.Scale < 1.0 {
		dir = "down"
	}
	_ = sendKeybdInput(0x11, 0, 0) // VK_CONTROL down
	defer sendKeybdInput(0x11, 0, keyEventfKeyUp)
	return d.Scroll(ctx, protocol.ScrollParams{Direction: dir, Amount: ticks, DurationMs: dur, Human: p.Human})
}

func (d *WindowsDriver) MultiTap(ctx context.Context, p protocol.MultiTapParams) error {
	if d.ensureTouchInjection() {
		contactsDown := make([]winPointerTouchInfo, len(p.Points))
		contactsUp := make([]winPointerTouchInfo, len(p.Points))
		for i, pt := range p.Points {
			contactsDown[i] = makeTouchContact(uint32(i), int32(pt[0]), int32(pt[1]), pointerFlagInRange|pointerFlagInContact|pointerFlagDown)
			contactsUp[i] = makeTouchContact(uint32(i), int32(pt[0]), int32(pt[1]), pointerFlagUp)
		}
		if injectTouches(contactsDown) {
			err := sleepCtx(ctx, time.Duration(p.DurationMs)*time.Millisecond)
			injectTouches(contactsUp)
			return err
		}
	}
	for i, pt := range p.Points {
		if err := d.Click(ctx, protocol.ClickParams{X: int(pt[0]), Y: int(pt[1]), Button: "left", Clicks: 1, DurationMs: p.DurationMs, Human: p.Human, Jitter: p.Jitter}); err != nil {
			return err
		}
		if i < len(p.Points)-1 && p.StaggerMs > 0 {
			if err := sleepCtx(ctx, time.Duration(p.StaggerMs)*time.Millisecond); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d *WindowsDriver) TwoFingerSwipe(ctx context.Context, p protocol.TwoFingerSwipeParams) error {
	return d.Swipe(ctx, protocol.SwipeParams{X1: p.X1, Y1: p.Y1, X2: p.X2, Y2: p.Y2, DurationMs: p.DurationMs, Human: p.Human, Jitter: p.Jitter})
}

func (d *WindowsDriver) Rotate(ctx context.Context, p protocol.RotateParams) error {
	// Emulate rotational drag on primary finger around (X, Y)
	startRad := p.StartAngle * math.Pi / 180.0
	endRad := (p.StartAngle + p.Angle) * math.Pi / 180.0
	steps := max(8, min(48, int(math.Abs(p.Angle)/8)))
	wps := make([][2]float64, 0, steps+1)
	for i := 0; i <= steps; i++ {
		th := startRad + (endRad-startRad)*float64(i)/float64(steps)
		wps = append(wps, [2]float64{
			float64(p.X) + float64(p.Radius)*math.Cos(th),
			float64(p.Y) + float64(p.Radius)*math.Sin(th),
		})
	}
	return d.Gesture(ctx, protocol.GestureParams{
		Strokes: []protocol.GestureStroke{{Points: wps, DurationMs: p.DurationMs, Smooth: true}},
	})
}

func (d *WindowsDriver) Joystick(ctx context.Context, p protocol.JoystickParams) error {
	s, _ := d.GetScreenInfo()
	w, h := max(1, s.Width), max(1, s.Height)

	d.mu.Lock()
	start, pts, moveMs := planJoystickTrajectory(p, w, h, d.rng)
	stepDurs := human.ComputeMoveStepDurations(len(pts), moveMs, p.Human, d.rng)
	btnRng := rand.New(rand.NewSource(d.rng.Int63()))
	d.mu.Unlock()

	if d.ensureTouchInjection() {
		if err, ok := d.joystickMultiTouch(ctx, start, pts, stepDurs, p, w, h, btnRng); ok {
			return err
		}
	}
	return d.joystickMouseFallback(ctx, start, pts, stepDurs, p, w, h, btnRng)
}

func (d *WindowsDriver) joystickMultiTouch(
	ctx context.Context,
	start human.Vec2,
	pts []human.Vec2,
	stepDurs []time.Duration,
	p protocol.JoystickParams,
	w, h int,
	btnRng *rand.Rand,
) (error, bool) {
	var (
		touchMu       sync.Mutex
		active        = make(map[uint32]winPointerTouchInfo)
		stickAccepted = false
	)
	buildBatch := func(overrideID uint32, overrideContact winPointerTouchInfo) []winPointerTouchInfo {
		batch := make([]winPointerTouchInfo, 0, len(active)+1)
		for id, c := range active {
			if id == overrideID {
				continue
			}
			c.PointerInfo.PointerFlags = pointerFlagInRange | pointerFlagInContact | pointerFlagUpdate
			batch = append(batch, c)
		}
		batch = append(batch, overrideContact)
		return batch
	}
	defer func() {
		touchMu.Lock()
		if len(active) > 0 {
			ups := make([]winPointerTouchInfo, 0, len(active))
			for id, c := range active {
				ups = append(ups, makeTouchContact(id, c.PointerInfo.PtPixelLocation.X, c.PointerInfo.PtPixelLocation.Y, pointerFlagUp))
			}
			active = make(map[uint32]winPointerTouchInfo)
			injectTouches(ups)
		}
		touchMu.Unlock()
	}()

	touchMu.Lock()
	sx, sy := int32(math.Round(start.X)), int32(math.Round(start.Y))
	downStick := makeTouchContact(0, sx, sy, pointerFlagInRange|pointerFlagInContact|pointerFlagDown)
	if !injectTouches([]winPointerTouchInfo{downStick}) {
		touchMu.Unlock()
		return nil, false
	}
	stickAccepted = true
	downStick.PointerInfo.PointerFlags = pointerFlagInRange | pointerFlagInContact | pointerFlagUpdate
	active[0] = downStick
	touchMu.Unlock()

	err := runJoystickWithButtons(
		ctx,
		p.Buttons,
		p.Human,
		w, h,
		btnRng,
		func(stickCtx context.Context) error {
			for i, pt := range pts {
				if i < len(stepDurs) && stepDurs[i] > 0 {
					if err := sleepCtx(stickCtx, stepDurs[i]); err != nil {
						return err
					}
				}
				touchMu.Lock()
				if stickCtx.Err() == nil {
					if _, exists := active[0]; exists {
						upd := makeTouchContact(0, int32(math.Round(pt.X)), int32(math.Round(pt.Y)), pointerFlagInRange|pointerFlagInContact|pointerFlagUpdate)
						batch := buildBatch(0, upd)
						active[0] = upd
						injectTouches(batch)
					}
				}
				touchMu.Unlock()
			}
			if err := sleepCtx(stickCtx, time.Duration(p.HoldMs)*time.Millisecond); err != nil {
				return err
			}
			touchMu.Lock()
			if c, exists := active[0]; exists {
				up := makeTouchContact(0, c.PointerInfo.PtPixelLocation.X, c.PointerInfo.PtPixelLocation.Y, pointerFlagUp)
				batch := buildBatch(0, up)
				delete(active, 0)
				injectTouches(batch)
			}
			touchMu.Unlock()
			return nil
		},
		func(btnCtx context.Context, idx, bx, by, durMs int) error {
			id := uint32(idx + 1)
			touchMu.Lock()
			if btnCtx.Err() != nil {
				touchMu.Unlock()
				return btnCtx.Err()
			}
			down := makeTouchContact(id, int32(bx), int32(by), pointerFlagInRange|pointerFlagInContact|pointerFlagDown)
			batch := buildBatch(id, down)
			down.PointerInfo.PointerFlags = pointerFlagInRange | pointerFlagInContact | pointerFlagUpdate
			active[id] = down
			injectTouches(batch)
			touchMu.Unlock()

			waitErr := sleepCtx(btnCtx, time.Duration(durMs)*time.Millisecond)

			touchMu.Lock()
			if _, exists := active[id]; exists {
				up := makeTouchContact(id, int32(bx), int32(by), pointerFlagUp)
				upBatch := buildBatch(id, up)
				delete(active, id)
				injectTouches(upBatch)
			}
			touchMu.Unlock()
			return waitErr
		},
	)
	return err, stickAccepted
}

func (d *WindowsDriver) joystickMouseFallback(
	ctx context.Context,
	start human.Vec2,
	pts []human.Vec2,
	stepDurs []time.Duration,
	p protocol.JoystickParams,
	w, h int,
	btnRng *rand.Rand,
) error {
	var (
		cursorMu  sync.Mutex
		curPos    = start
		stickHeld bool
	)
	defer func() {
		cursorMu.Lock()
		if stickHeld {
			lx, ly := d.toAbsoluteMouse(curPos.X, curPos.Y)
			_ = sendMouseInput(lx, ly, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
			stickHeld = false
		}
		cursorMu.Unlock()
	}()

	stickFn := func(stickCtx context.Context) error {
		cursorMu.Lock()
		if err := d.moveAbsolute(start); err != nil {
			cursorMu.Unlock()
			return err
		}
		ax, ay := d.toAbsoluteMouse(start.X, start.Y)
		if err := sendMouseInput(ax, ay, 0, mouseEventfLeftDown|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
			cursorMu.Unlock()
			return err
		}
		stickHeld = true
		curPos = start
		cursorMu.Unlock()

		for i, pt := range pts {
			if i < len(stepDurs) && stepDurs[i] > 0 {
				if err := sleepCtx(stickCtx, stepDurs[i]); err != nil {
					return err
				}
			}
			cursorMu.Lock()
			if stickCtx.Err() == nil && stickHeld {
				if err := d.moveAbsolute(pt); err != nil {
					cursorMu.Unlock()
					return err
				}
				curPos = pt
			}
			cursorMu.Unlock()
		}
		if err := sleepCtx(stickCtx, time.Duration(p.HoldMs)*time.Millisecond); err != nil {
			return err
		}
		cursorMu.Lock()
		if stickHeld {
			lx, ly := d.toAbsoluteMouse(curPos.X, curPos.Y)
			_ = sendMouseInput(lx, ly, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
			stickHeld = false
		}
		cursorMu.Unlock()
		return nil
	}

	buttonFn := func(btnCtx context.Context, _ int, bx, by, durMs int) error {
		cursorMu.Lock()
		defer cursorMu.Unlock()
		if btnCtx.Err() != nil {
			return btnCtx.Err()
		}
		wasHeld := stickHeld
		if wasHeld {
			lx, ly := d.toAbsoluteMouse(curPos.X, curPos.Y)
			_ = sendMouseInput(lx, ly, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
			stickHeld = false
		}
		target := human.Vec2{X: float64(bx), Y: float64(by)}
		if err := d.moveAbsolute(target); err != nil {
			return err
		}
		ax, ay := d.toAbsoluteMouse(target.X, target.Y)
		if err := sendMouseInput(ax, ay, 0, mouseEventfLeftDown|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
			return err
		}
		err := sleepCtx(btnCtx, time.Duration(min(durMs, 80))*time.Millisecond)
		_ = sendMouseInput(ax, ay, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
		if wasHeld && btnCtx.Err() == nil {
			_ = d.moveAbsolute(curPos)
			sx, sy := d.toAbsoluteMouse(curPos.X, curPos.Y)
			if sendMouseInput(sx, sy, 0, mouseEventfLeftDown|mouseEventfAbsolute|mouseEventfVirtualDesk) == nil {
				stickHeld = true
			}
		}
		return err
	}

	return runJoystickWithButtons(ctx, p.Buttons, p.Human, w, h, btnRng, stickFn, buttonFn)
}

func (d *WindowsDriver) Gesture(ctx context.Context, p protocol.GestureParams) error {
	strokes := p.Strokes
	if len(strokes) == 0 && len(p.Segments) > 0 {
		for _, seg := range p.Segments {
			strokes = append(strokes, seg.Strokes...)
		}
	}
	if len(strokes) == 0 {
		return nil
	}
	s, _ := d.GetScreenInfo()
	w, h := max(1, s.Width), max(1, s.Height)
	primary := strokes[0]
	pts := make([]human.Vec2, len(primary.Points))
	for i, pt := range primary.Points {
		pts[i] = human.ClampVec(pt[0], pt[1], w, h)
	}
	if primary.Smooth && len(pts) >= 3 {
		pts = human.SampleCatmullRom(pts, 6, w, h)
	}
	d.mu.Lock()
	stepDurs := human.ComputeMoveStepDurations(max(0, len(pts)-2), primary.DurationMs, false, d.rng)
	d.mu.Unlock()
	if err := d.moveAbsolute(pts[0]); err != nil {
		return err
	}
	ax, ay := d.toAbsoluteMouse(pts[0].X, pts[0].Y)
	if err := sendMouseInput(ax, ay, 0, mouseEventfLeftDown|mouseEventfAbsolute|mouseEventfVirtualDesk); err != nil {
		return err
	}
	err := d.movePath(ctx, pts[1:], stepDurs)
	last := pts[len(pts)-1]
	lx, ly := d.toAbsoluteMouse(last.X, last.Y)
	_ = sendMouseInput(lx, ly, 0, mouseEventfLeftUp|mouseEventfAbsolute|mouseEventfVirtualDesk)
	return err
}

func (d *WindowsDriver) TypeText(ctx context.Context, p protocol.TypeParams) error {
	if p.Clear {
		_ = d.KeyCombo(ctx, protocol.KeyParams{Key: "CTRL+A", Keys: []string{"CTRL", "A"}, Action: "press", Repeat: 1})
		_ = d.KeyCombo(ctx, protocol.KeyParams{Key: "BACKSPACE", Keys: []string{"BACKSPACE"}, Action: "press", Repeat: 1})
		if err := sleepCtx(ctx, 25*time.Millisecond); err != nil {
			return err
		}
	}

	if p.Mode == "paste" {
		if err := d.SetClipboard(ctx, p.Text); err != nil {
			return err
		}
		if err := d.KeyCombo(ctx, protocol.KeyParams{Key: "CTRL+V", Keys: []string{"CTRL", "V"}, Action: "press", Repeat: 1}); err != nil {
			return err
		}
	} else {
		runes := []rune(p.Text)
		stepwise := (p.Mode == "step" && (p.DelayMs > 0 || p.Human)) || (p.Mode != "paste" && p.Human)
		var typeRng *rand.Rand
		if stepwise && p.Human {
			d.mu.Lock()
			typeRng = rand.New(rand.NewSource(d.rng.Int63()))
			d.mu.Unlock()
		}
		for i, r := range runes {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			for _, u := range utf16.Encode([]rune{r}) {
				if err := sendKeybdInput(0, u, keyEventfUnicode); err != nil {
					return err
				}
				if err := sendKeybdInput(0, u, keyEventfUnicode|keyEventfKeyUp); err != nil {
					return err
				}
			}
			if stepwise && i < len(runes)-1 {
				delayMs := human.ComputeTypeCharDelayMs(p.DelayMs, r, runes[i+1], p.Human, typeRng)
				if delayMs > 0 {
					if err := sleepCtx(ctx, time.Duration(delayMs)*time.Millisecond); err != nil {
						return err
					}
				}
			}
		}
	}

	if p.Submit {
		if err := sleepCtx(ctx, 25*time.Millisecond); err != nil {
			return err
		}
		return d.KeyCombo(ctx, protocol.KeyParams{Key: "ENTER", Keys: []string{"ENTER"}, Action: "press", Repeat: 1})
	}
	return nil
}

func (d *WindowsDriver) KeyCombo(ctx context.Context, p protocol.KeyParams) error {
	tokens := p.Keys
	if len(tokens) == 0 {
		var err error
		tokens, _, err = protocol.ParseKeyCombo(p.Key)
		if err != nil {
			return err
		}
	}

	type vkSpec struct {
		vk  uint16
		ext bool
	}
	specs := make([]vkSpec, 0, len(tokens))
	for _, tok := range tokens {
		vk, ext, ok := winVirtualKey(tok)
		if !ok {
			return fmt.Errorf("unsupported Windows key %q", tok)
		}
		specs = append(specs, vkSpec{vk: vk, ext: ext})
	}

	repeat := max(1, p.Repeat)
	for r := 0; r < repeat; r++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		switch p.Action {
		case "down":
			for _, sp := range specs {
				fl := uint32(0)
				if sp.ext {
					fl |= keyEventfExtendedKey
				}
				if err := sendKeybdInput(sp.vk, 0, fl); err != nil {
					return err
				}
			}
		case "up":
			for i := len(specs) - 1; i >= 0; i-- {
				fl := uint32(keyEventfKeyUp)
				if specs[i].ext {
					fl |= keyEventfExtendedKey
				}
				if err := sendKeybdInput(specs[i].vk, 0, fl); err != nil {
					return err
				}
			}
		default: // "press"
			held := make([]vkSpec, 0, len(specs))
			for _, sp := range specs {
				fl := uint32(0)
				if sp.ext {
					fl |= keyEventfExtendedKey
				}
				if err := sendKeybdInput(sp.vk, 0, fl); err != nil {
					for i := len(held) - 1; i >= 0; i-- {
						ufl := uint32(keyEventfKeyUp)
						if held[i].ext {
							ufl |= keyEventfExtendedKey
						}
						_ = sendKeybdInput(held[i].vk, 0, ufl)
					}
					return err
				}
				held = append(held, sp)
			}
			holdErr := sleepCtx(ctx, 20*time.Millisecond)
			for i := len(held) - 1; i >= 0; i-- {
				fl := uint32(keyEventfKeyUp)
				if held[i].ext {
					fl |= keyEventfExtendedKey
				}
				if err := sendKeybdInput(held[i].vk, 0, fl); err != nil && holdErr == nil {
					holdErr = err
				}
			}
			if holdErr != nil {
				return holdErr
			}
		}
		if r < repeat-1 {
			if err := sleepCtx(ctx, 35*time.Millisecond); err != nil {
				return err
			}
		}
	}
	return nil
}

func (d *WindowsDriver) Launch(ctx context.Context, p protocol.LaunchParams) (string, error) {
	target := strings.TrimSpace(p.App)
	if target == "" {
		target = strings.TrimSpace(p.PackageName)
	}
	if target == "" {
		target = strings.TrimSpace(p.Component)
	}
	if target == "" {
		return "", errors.New("launch requires --app")
	}

	if len(p.Args) > 0 || filepath.IsAbs(target) {
		cmd := exec.Command(target, p.Args...)
		if err := cmd.Start(); err == nil {
			go func() { _ = cmd.Wait() }()
			return target, nil
		}
	}
	if err := shellExecute("open", target, strings.Join(p.Args, " ")); err != nil {
		return "", fmt.Errorf("failed to launch %q: %w", target, err)
	}
	return target, nil
}

func (d *WindowsDriver) OpenURL(ctx context.Context, url string) error {
	return shellExecute("open", url, "")
}

func shellExecute(verb, file, args string) error {
	v, _ := syscall.UTF16PtrFromString(verb)
	f, _ := syscall.UTF16PtrFromString(file)
	var a *uint16
	if args != "" {
		a, _ = syscall.UTF16PtrFromString(args)
	}
	r, _, _ := procShellExecuteW.Call(0, uintptr(unsafe.Pointer(v)), uintptr(unsafe.Pointer(f)), uintptr(unsafe.Pointer(a)), 0, uintptr(swShow))
	if r <= 32 {
		return fmt.Errorf("ShellExecuteW returned code %d", r)
	}
	return nil
}

func (d *WindowsDriver) ListWindows(ctx context.Context) ([]protocol.WindowInfoDto, error) {
	fg, _, _ := procGetForegroundWindow.Call()
	list := make([]protocol.WindowInfoDto, 0, 16)

	enumWindowsWith(procEnumWindows, false, 0, func(hwnd uintptr) bool {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return true
		}
		title := getWindowTitle(hwnd)
		if strings.TrimSpace(title) == "" {
			return true
		}
		var rc winRect
		_, _, _ = procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
		var pid uint32
		_, _, _ = procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
		icon, _, _ := procIsIconic.Call(hwnd)
		list = append(list, protocol.WindowInfoDto{
			ID:        fmt.Sprintf("0x%x", hwnd),
			PID:       int(pid),
			Title:     title,
			Bounds:    protocol.BoundsDto{Left: int(rc.Left), Top: int(rc.Top), Right: int(rc.Right), Bottom: int(rc.Bottom)},
			Focused:   hwnd == fg,
			Minimized: icon != 0,
		})
		return true
	})
	return list, nil
}

func (d *WindowsDriver) FocusWindow(ctx context.Context, p protocol.WindowsParams) (protocol.WindowInfoDto, error) {
	wins, err := d.ListWindows(ctx)
	if err != nil {
		return protocol.WindowInfoDto{}, err
	}
	match, ok := matchWindow(wins, p)
	if !ok {
		return protocol.WindowInfoDto{}, fmt.Errorf("%w: matching window not found", protocol.CauseTargetNotFound)
	}

	hwndVal, err := strconv.ParseUint(strings.TrimPrefix(match.ID, "0x"), 16, 64)
	if err != nil {
		return protocol.WindowInfoDto{}, err
	}
	hwnd := uintptr(hwndVal)

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if match.Minimized {
		_, _, _ = procShowWindow.Call(hwnd, uintptr(swRestore))
	}
	fg, _, _ := procGetForegroundWindow.Call()
	curTid, _, _ := procGetCurrentThreadId.Call()
	fgTid, _, _ := procGetWindowThreadProcessId.Call(fg, 0)
	if fgTid != 0 && fgTid != curTid {
		_, _, _ = procAttachThreadInput.Call(curTid, fgTid, 1)
		defer procAttachThreadInput.Call(curTid, fgTid, 0)
	}
	_, _, _ = procBringWindowToTop.Call(hwnd)
	_, _, _ = procSetForegroundWindow.Call(hwnd)
	match.Focused = true
	return match, nil
}

func openClipboardWithRetry(ctx context.Context) bool {
	for i := 0; i < 5; i++ {
		if ok, _, _ := procOpenClipboard.Call(0); ok != 0 {
			return true
		}
		if sleepCtx(ctx, 10*time.Millisecond) != nil {
			return false
		}
	}
	return false
}

func (d *WindowsDriver) GetClipboard(ctx context.Context) (string, error) {
	if !openClipboardWithRetry(ctx) {
		return "", errors.New("OpenClipboard failed")
	}
	defer procCloseClipboard.Call()

	h, _, _ := procGetClipboardData.Call(uintptr(cfUnicodeText))
	if h == 0 {
		return "", nil
	}
	memBytes, _, _ := procGlobalSize.Call(h)
	ptr, _, _ := procGlobalLock.Call(h)
	if ptr == 0 {
		return "", errors.New("GlobalLock failed")
	}
	defer procGlobalUnlock.Call(h)

	if memBytes < 2 {
		return "", nil
	}
	const maxBytes = uintptr(4 * 1024 * 1024 * 2)
	if memBytes > maxBytes {
		memBytes = maxBytes
	}
	units := make([]uint16, memBytes/2)
	copyMemory(unsafe.Pointer(&units[0]), ptr, uintptr(len(units)*2))
	n := len(units)
	for i, u := range units {
		if u == 0 {
			n = i
			break
		}
	}
	return string(utf16.Decode(units[:n])), nil
}

func (d *WindowsDriver) SetClipboard(ctx context.Context, text string) error {
	if !openClipboardWithRetry(ctx) {
		return errors.New("OpenClipboard failed")
	}
	defer procCloseClipboard.Call()

	_, _, _ = procEmptyClipboard.Call()
	units := utf16.Encode([]rune(text))
	units = append(units, 0)
	byteLen := uintptr(len(units) * 2)

	hMem, _, _ := procGlobalAlloc.Call(uintptr(gmemMoveable), byteLen)
	if hMem == 0 {
		return errors.New("GlobalAlloc failed")
	}
	ptr, _, _ := procGlobalLock.Call(hMem)
	if ptr == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return errors.New("GlobalLock failed")
	}
	_, _, _ = procRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&units[0])), byteLen)
	_, _, _ = procGlobalUnlock.Call(hMem)

	res, _, _ := procSetClipboardData.Call(uintptr(cfUnicodeText), hMem)
	if res == 0 {
		_, _, _ = procGlobalFree.Call(hMem)
		return errors.New("SetClipboardData failed")
	}
	return nil
}

func (d *WindowsDriver) RunShell(ctx context.Context, p protocol.ShellParams) (protocol.ShellResult, error) {
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	sctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	shellName := strings.ToLower(strings.TrimSpace(p.Shell))
	var cmd *exec.Cmd
	if shellName == "cmd" {
		cmd = exec.CommandContext(sctx, "cmd.exe", "/C", p.Command)
	} else {
		cmd = exec.CommandContext(sctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", p.Command)
	}
	if p.Cwd != "" {
		cmd.Dir = p.Cwd
	}

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	start := time.Now()
	err := cmd.Run()
	dur := time.Since(start).Milliseconds()

	exitCode := 0
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			exitCode = exitErr.ExitCode()
		} else if errors.Is(sctx.Err(), context.DeadlineExceeded) {
			exitCode = -1
		} else {
			return protocol.ShellResult{}, err
		}
	}
	return protocol.ShellResult{
		ExitCode:   exitCode,
		Stdout:     stdout.String(),
		Stderr:     stderr.String(),
		DurationMs: dur,
		TimedOut:   errors.Is(sctx.Err(), context.DeadlineExceeded),
	}, nil
}

func ShowConfirmDialog(ctx context.Context, title, description string) bool {
	type res struct{ approved bool }
	ch := make(chan res, 1)
	go func() {
		t, _ := syscall.UTF16PtrFromString("OmniPilot Approval — " + title)
		m, _ := syscall.UTF16PtrFromString(description)
		r, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), uintptr(mbYesNo|mbIconWarning|mbSystemModal|mbSetForeground|mbTopMost))
		ch <- res{approved: int(r) == idYes}
	}()
	select {
	case <-ctx.Done():
		return false
	case r := <-ch:
		return r.approved
	}
}

func StartGlobalHotkeyMonitor(ctx context.Context, onTogglePause func(), onDisconnect func()) {
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		tid, _, _ := procGetCurrentThreadId.Call()
		// Ctrl+Alt+P (0x50) -> id 1; Ctrl+Alt+Q (0x51) -> id 2
		r1, _, _ := procRegisterHotKey.Call(0, 1, uintptr(modControl|modAlt), 0x50)
		r2, _, _ := procRegisterHotKey.Call(0, 2, uintptr(modControl|modAlt), 0x51)
		if r1 == 0 && r2 == 0 {
			return
		}
		defer func() {
			if r1 != 0 {
				_, _, _ = procUnregisterHotKey.Call(0, 1)
			}
			if r2 != 0 {
				_, _, _ = procUnregisterHotKey.Call(0, 2)
			}
		}()

		var msg struct {
			Hwnd    uintptr
			Message uint32
			WParam  uintptr
			LParam  uintptr
			Time    uint32
			Pt      winPoint
		}
		// Force Win32 message queue creation on this locked thread before allowing PostThreadMessageW.
		_, _, _ = procPeekMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0, 0)

		doneWatch := make(chan struct{})
		defer close(doneWatch)
		go func() {
			select {
			case <-ctx.Done():
				_, _, _ = procPostThreadMessageW.Call(tid, uintptr(wmQuit), 0, 0)
			case <-doneWatch:
			}
		}()

		for {
			ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
			if int32(ret) <= 0 {
				return
			}
			if msg.Message == wmHotKey {
				if msg.WParam == 1 && onTogglePause != nil {
					onTogglePause()
				} else if msg.WParam == 2 && onDisconnect != nil {
					onDisconnect()
					return
				}
			}
		}
	}()
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}
