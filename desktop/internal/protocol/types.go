package protocol

import (
	"encoding/json"
	"errors"
)

const AppVersion = "1.0.0"

var (
	CauseUnknownCommand = errors.New("unknown command")
	CauseInvalidPayload = errors.New("invalid payload")
	CauseTargetNotFound = errors.New("target not found")
	CauseUnsupported    = errors.New("unsupported operation")
	CauseAudioBlocked   = errors.New("audio capture blocked or unavailable")
)

const (
	ErrAuthFailed             = "ERR_AUTH_FAILED"
	ErrDeviceOffline          = "ERR_DEVICE_OFFLINE"
	ErrTargetNotFound         = "ERR_TARGET_NOT_FOUND"
	ErrAmbiguousTarget        = "ERR_AMBIGUOUS_TARGET"
	ErrPausedByUser           = "ERR_PAUSED_BY_USER"
	ErrUserDenied             = "ERR_USER_DENIED"
	ErrAccessibilityDisabled  = "ERR_ACCESSIBILITY_DISABLED"
	ErrMediaProjectionReq     = "ERR_MEDIA_PROJECTION_REQUIRED"
	ErrAudioBlockedByApp      = "ERR_AUDIO_BLOCKED_BY_APP"
	ErrStoragePermission      = "ERR_STORAGE_PERMISSION"
	ErrInvalidPayload         = "ERR_INVALID_PAYLOAD"
	ErrUnknownCommand         = "ERR_UNKNOWN_COMMAND"
	ErrUnsupported            = "ERR_UNSUPPORTED"
	ErrTimeout                = "ERR_TIMEOUT"
	ErrInternal               = "ERR_INTERNAL"
)

type WsEnvelope struct {
	Type         string          `json:"type"`
	Nonce        string          `json:"nonce,omitempty"`
	ServerTs     int64           `json:"serverTs,omitempty"`
	SessionToken string          `json:"sessionToken,omitempty"`
	Code         string          `json:"code,omitempty"`
	Message      string          `json:"message,omitempty"`
	ID           string          `json:"id,omitempty"`
	Command      string          `json:"command,omitempty"`
	Params       json.RawMessage `json:"params,omitempty"`
}

type AuthResponseMsg struct {
	Type         string   `json:"type"`
	DeviceID     string   `json:"deviceId"`
	DeviceName   string   `json:"deviceName"`
	Platform     string   `json:"platform"`
	OsVersion    string   `json:"osVersion,omitempty"`
	Arch         string   `json:"arch,omitempty"`
	AppVersion   string   `json:"appVersion"`
	Capabilities []string `json:"capabilities,omitempty"`
	Hmac         string   `json:"hmac"`
}

type CmdErrorDto struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type CmdResponseMsg struct {
	Type  string       `json:"type"`
	ID    string       `json:"id"`
	OK    bool         `json:"ok"`
	Data  any          `json:"data,omitempty"`
	Error *CmdErrorDto `json:"error,omitempty"`
}

type ScreenInfo struct {
	Width      int `json:"width"`
	Height     int `json:"height"`
	DensityDpi int `json:"densityDpi"`
	Rotation   int `json:"rotation"`
}

type PermissionsState struct {
	Accessibility   bool `json:"accessibility"`
	MediaProjection bool `json:"mediaProjection"`
	Storage         bool `json:"storage"`
	AudioRecord     bool `json:"audioRecord"`
	Notification    bool `json:"notification"`
	ShellAllowed    bool `json:"shellAllowed"`
}

type DeviceStatusMsg struct {
	Type          string           `json:"type"`
	Paused        bool             `json:"paused"`
	Permissions   PermissionsState `json:"permissions"`
	Screen        ScreenInfo       `json:"screen"`
	ActiveWindow  string           `json:"activeWindow,omitempty"`
	ActivePackage string           `json:"activePackage,omitempty"`
	Platform      string           `json:"platform"`
	OsVersion     string           `json:"osVersion,omitempty"`
	Arch          string           `json:"arch,omitempty"`
	DeviceName    string           `json:"deviceName"`
	AppVersion    string           `json:"appVersion"`
}

type BoundsDto struct {
	Left   int `json:"left"`
	Top    int `json:"top"`
	Right  int `json:"right"`
	Bottom int `json:"bottom"`
}

type PointDto struct {
	X int `json:"x"`
	Y int `json:"y"`
}

type UiElementDto struct {
	Index         int       `json:"index"`
	Text          string    `json:"text"`
	ContentDesc   string    `json:"contentDesc"`
	ResourceID    string    `json:"resourceId"`
	ClassName     string    `json:"className"`
	Bounds        BoundsDto `json:"bounds"`
	Center        PointDto  `json:"center"`
	Clickable     bool      `json:"clickable"`
	LongClickable bool      `json:"longClickable"`
	Editable      bool      `json:"editable"`
	Scrollable    bool      `json:"scrollable"`
	Checkable     bool      `json:"checkable"`
	Checked       bool      `json:"checked"`
	Focused       bool      `json:"focused"`
	Enabled       bool      `json:"enabled"`
}

type WindowInfoDto struct {
	ID        string    `json:"id"`
	PID       int       `json:"pid"`
	Title     string    `json:"title"`
	AppName   string    `json:"appName,omitempty"`
	Bounds    BoundsDto `json:"bounds"`
	Focused   bool      `json:"focused"`
	Minimized bool      `json:"minimized"`
}

type FileEntryDto struct {
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	IsDir      bool   `json:"isDir"`
	ModifiedAt int64  `json:"modifiedAt"`
}

type BinaryFrameMetadata struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Mime       string `json:"mime"`
	ChunkIndex int    `json:"chunkIndex"`
	TotalChunks int   `json:"totalChunks"`
	Sha256     string `json:"sha256,omitempty"`
}

type CapturedScreen struct {
	PngBytes     []byte
	Method       string
	Screen       ScreenInfo
	ActiveWindow string
}

type AudioCaptureResult struct {
	WavBytes           []byte
	DurationSec        int
	Source             string
	SampleRate         int
	Channels           int
	DrmOrOptOutWarning bool
}

type ShellResult struct {
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	DurationMs int64  `json:"durationMs"`
	TimedOut   bool   `json:"timedOut,omitempty"`
}
