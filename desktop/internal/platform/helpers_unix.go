//go:build linux || darwin

package platform

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"math/rand"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Codeleafly/OmniPilot/desktop/internal/human"
	"github.com/Codeleafly/OmniPilot/desktop/internal/protocol"
)

func desktopCapabilities() []string {
	return []string{
		"screenshot", "ui_tree", "tap", "click", "move", "scroll", "swipe",
		"pinch", "multi_tap", "two_finger_swipe", "rotate", "joystick", "gesture",
		"combo", "draw", "region_hash", "fill_form", "type", "key", "hotkey",
		"launch", "open_url", "windows", "clipboard", "files", "audio", "shell",
		"observe", "wait_for", "workflow", "action_status", "screen_keep_awake",
	}
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func clampScreenBounds(s protocol.ScreenInfo) (int, int) {
	return max(1, s.Width), max(1, s.Height)
}

func planMovePath(start human.Vec2, p protocol.MoveParams, w, h int, rng *rand.Rand) ([]human.Vec2, int) {
	jitter := human.EffectiveJitter(p.Human, p.Jitter, 3)
	dur := human.HumanDuration(max(1, p.DurationMs), p.Human, rng)
	if p.DurationMs == 0 {
		dur = 0
	}
	if p.X != nil && p.Y != nil {
		end := human.JitterPoint(float64(*p.X), float64(*p.Y), jitter, w, h, rng)
		steps := max(8, min(64, dur/12))
		return human.ComputeMoveTrajectory(start, end, p.Curve, p.Human, w, h, steps, rng), dur
	}
	raw := make([]human.Vec2, 0, len(p.Waypoints)+1)
	first := human.JitterPoint(p.Waypoints[0][0], p.Waypoints[0][1], jitter, w, h, rng)
	raw = append(raw, start)
	_ = first
	for _, wp := range p.Waypoints {
		raw = append(raw, human.JitterPoint(wp[0], wp[1], jitter, w, h, rng))
	}
	return human.SampleCatmullRom(raw, 6, w, h), dur
}

func planSwipePath(p protocol.SwipeParams, w, h int, rng *rand.Rand) ([]human.Vec2, int) {
	jitter := human.EffectiveJitter(p.Human, p.Jitter, 4)
	start := human.JitterPoint(float64(p.X1), float64(p.Y1), jitter, w, h, rng)
	end := human.JitterPoint(float64(p.X2), float64(p.Y2), jitter, w, h, rng)
	dur := human.HumanDuration(p.DurationMs, p.Human, rng)
	steps := max(10, min(64, dur/12))
	return human.ComputeMoveTrajectory(start, end, p.Curve, p.Human, w, h, steps, rng), dur
}

func rotateToGesture(p protocol.RotateParams) protocol.GestureParams {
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
	return protocol.GestureParams{
		Strokes: []protocol.GestureStroke{{Points: wps, DurationMs: p.DurationMs, Smooth: true}},
	}
}

func planGesturePrimary(p protocol.GestureParams, w, h int) ([]human.Vec2, int, bool) {
	strokes := p.Strokes
	if len(strokes) == 0 && len(p.Segments) > 0 {
		for _, seg := range p.Segments {
			strokes = append(strokes, seg.Strokes...)
		}
	}
	if len(strokes) == 0 || len(strokes[0].Points) == 0 {
		return nil, 0, false
	}
	primary := strokes[0]
	pts := make([]human.Vec2, len(primary.Points))
	for i, pt := range primary.Points {
		pts[i] = human.ClampVec(pt[0], pt[1], w, h)
	}
	if primary.Smooth && len(pts) >= 3 {
		pts = human.SampleCatmullRom(pts, 6, w, h)
	}
	return pts, primary.DurationMs, true
}

func runPosixShell(ctx context.Context, p protocol.ShellParams, defaultShell string) (protocol.ShellResult, error) {
	timeoutMs := p.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = 30_000
	}
	sctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	shellReq := strings.TrimSpace(p.Shell)
	var shellBin string
	if shellReq != "" {
		resolved, err := exec.LookPath(shellReq)
		if err != nil {
			return protocol.ShellResult{}, fmt.Errorf("requested shell %q not found: %w", shellReq, err)
		}
		shellBin = resolved
	} else {
		for _, cand := range []string{defaultShell, "sh"} {
			if cand == "" {
				continue
			}
			if resolved, err := exec.LookPath(cand); err == nil {
				shellBin = resolved
				break
			}
		}
		if shellBin == "" {
			shellBin = "/bin/sh"
		}
	}

	cmd := exec.CommandContext(sctx, shellBin, "-c", p.Command)
	if p.Cwd != "" {
		cmd.Dir = p.Cwd
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 500 * time.Millisecond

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

func appendMono16(dst *bytes.Buffer, raw []byte, nFrames, chans, bps int, isFloat bool) {
	var tmp [2]byte
	for f := 0; f < nFrames; f++ {
		sum := 0.0
		base := f * chans * bps
		for c := 0; c < chans; c++ {
			off := base + c*bps
			if off+bps > len(raw) {
				break
			}
			switch {
			case isFloat && bps == 4:
				bits := binary.LittleEndian.Uint32(raw[off : off+4])
				v := float64(math.Float32frombits(bits))
				sum += human.Clamp(v, -1.0, 1.0) * 32767.0
			case !isFloat && bps == 1:
				// WAV 8-bit PCM is unsigned [0..255] centered at 128
				sum += (float64(raw[off]) - 128.0) * 256.0
			case !isFloat && bps == 2:
				sum += float64(int16(binary.LittleEndian.Uint16(raw[off : off+2])))
			case !isFloat && bps == 3:
				v := int32(raw[off]) | int32(raw[off+1])<<8 | int32(int8(raw[off+2]))<<16
				sum += float64(v >> 8)
			case !isFloat && bps == 4:
				v := int32(binary.LittleEndian.Uint32(raw[off : off+4]))
				sum += float64(v >> 16)
			}
		}
		avg := int16(human.Clamp(math.Round(sum/float64(max(1, chans))), -32768, 32767))
		binary.LittleEndian.PutUint16(tmp[:], uint16(avg))
		dst.Write(tmp[:])
	}
}

func resampleMono16(in []byte, srcRate, dstRate int) []byte {
	if srcRate <= 0 || srcRate == dstRate || len(in) < 4 {
		return in
	}
	srcSamples := len(in) / 2
	dstSamples := int(math.Round(float64(srcSamples) * float64(dstRate) / float64(srcRate)))
	if dstSamples <= 0 {
		return nil
	}
	out := make([]byte, dstSamples*2)
	ratio := float64(srcSamples-1) / float64(max(1, dstSamples-1))
	for i := 0; i < dstSamples; i++ {
		pos := float64(i) * ratio
		idx := int(pos)
		frac := pos - float64(idx)
		s0 := float64(int16(binary.LittleEndian.Uint16(in[idx*2 : idx*2+2])))
		s1 := s0
		if idx+1 < srcSamples {
			s1 = float64(int16(binary.LittleEndian.Uint16(in[(idx+1)*2 : (idx+1)*2+2])))
		}
		val := int16(human.Clamp(math.Round(s0+(s1-s0)*frac), -32768, 32767))
		binary.LittleEndian.PutUint16(out[i*2:i*2+2], uint16(val))
	}
	return out
}

func pcm16ToWav44100(pcm []byte, srcRate, srcChannels int) ([]byte, []byte) {
	if srcChannels < 1 {
		srcChannels = 1
	}
	if srcRate < 1 {
		srcRate = 44100
	}
	mono := pcm
	if srcChannels > 1 {
		var buf bytes.Buffer
		nFrames := len(pcm) / (2 * srcChannels)
		appendMono16(&buf, pcm, nFrames, srcChannels, 2, false)
		mono = buf.Bytes()
	}
	resamp := resampleMono16(mono, srcRate, 44100)
	header := human.BuildWavHeader(len(resamp), 44100, 1, 16)
	wav := make([]byte, 0, len(header)+len(resamp))
	wav = append(wav, header...)
	wav = append(wav, resamp...)
	return wav, resamp
}

func makeAudioResult(source string, durationSec int, wav, mono []byte) protocol.AudioCaptureResult {
	return protocol.AudioCaptureResult{
		WavBytes:           wav,
		DurationSec:        durationSec,
		Source:             source,
		SampleRate:         44100,
		Channels:           1,
		DrmOrOptOutWarning: human.IsPcm16Silent(mono),
	}
}

func recordFfmpegToWav(ctx context.Context, format, input string, durationSec int) ([]byte, []byte, error) {
	tmpFile, err := os.CreateTemp("", "omnipilot-ff-*.wav")
	if err != nil {
		return nil, nil, err
	}
	tmpPath := tmpFile.Name()
	_ = tmpFile.Close()
	defer os.Remove(tmpPath)

	rctx, cancel := context.WithTimeout(ctx, time.Duration(durationSec+4)*time.Second)
	defer cancel()
	cmd := exec.CommandContext(rctx, "ffmpeg", "-y", "-loglevel", "error", "-f", format, "-i", input, "-t", strconv.Itoa(durationSec), "-ar", "44100", "-ac", "1", "-f", "wav", tmpPath)
	if err := cmd.Run(); err != nil {
		return nil, nil, err
	}
	raw, err := os.ReadFile(tmpPath)
	if err != nil {
		return nil, nil, err
	}
	return normalizeWavTo44100Mono16(raw)
}

func normalizeWavTo44100Mono16(wavData []byte) ([]byte, []byte, error) {
	if len(wavData) < 44 || string(wavData[0:4]) != "RIFF" || string(wavData[8:12]) != "WAVE" {
		return nil, nil, errors.New("invalid RIFF/WAVE header")
	}

	var (
		hasFmt        bool
		hasData       bool
		audioFormat   uint16
		channels      uint16
		sampleRate    uint32
		bitsPerSample uint16
		isFloat       bool
		pcmData       []byte
	)

	off := 12
	for off+8 <= len(wavData) {
		chunkID := string(wavData[off : off+4])
		chunkSize := int(binary.LittleEndian.Uint32(wavData[off+4 : off+8]))
		off += 8
		if chunkSize < 0 || off+chunkSize > len(wavData) {
			if chunkID == "data" && off < len(wavData) {
				// Streaming WAV tools sometimes write 0xFFFFFFFF data size on early close.
				chunkSize = len(wavData) - off
			} else {
				break
			}
		}
		chunk := wavData[off : off+chunkSize]
		switch chunkID {
		case "fmt ":
			if len(chunk) >= 16 {
				audioFormat = binary.LittleEndian.Uint16(chunk[0:2])
				channels = binary.LittleEndian.Uint16(chunk[2:4])
				sampleRate = binary.LittleEndian.Uint32(chunk[4:8])
				bitsPerSample = binary.LittleEndian.Uint16(chunk[14:16])
				isFloat = audioFormat == 3
				if audioFormat == 0xFFFE && len(chunk) >= 40 {
					subData1 := binary.LittleEndian.Uint32(chunk[24:28])
					isFloat = subData1 == 3
				}
				hasFmt = true
			}
		case "data":
			pcmData = chunk
			hasData = true
		}
		off += chunkSize
		if chunkSize%2 == 1 && off < len(wavData) {
			off++
		}
	}

	if !hasFmt || !hasData {
		return nil, nil, errors.New("missing fmt or data chunk in WAV")
	}
	if channels == 0 || sampleRate == 0 || bitsPerSample == 0 {
		return nil, nil, errors.New("invalid WAV format parameters")
	}
	bps := int(bitsPerSample) / 8
	if bps < 1 || bps > 4 {
		return nil, nil, fmt.Errorf("unsupported WAV bits per sample: %d", bitsPerSample)
	}
	frameSize := int(channels) * bps
	nFrames := len(pcmData) / frameSize
	if nFrames == 0 {
		return nil, nil, errors.New("empty audio data captured")
	}

	var monoBuf bytes.Buffer
	if !isFloat && channels == 1 && bps == 2 {
		monoBuf.Write(pcmData[:nFrames*2])
	} else {
		appendMono16(&monoBuf, pcmData, nFrames, int(channels), bps, isFloat)
	}
	resamp := resampleMono16(monoBuf.Bytes(), int(sampleRate), 44100)
	hdr := human.BuildWavHeader(len(resamp), 44100, 1, 16)
	out := make([]byte, 0, len(hdr)+len(resamp))
	out = append(out, hdr...)
	out = append(out, resamp...)
	return out, resamp, nil
}

func scalePngIfNeeded(pngBytes []byte, targetW, targetH int) ([]byte, int, int, error) {
	cfg, err := png.DecodeConfig(bytes.NewReader(pngBytes))
	if err != nil {
		return pngBytes, targetW, targetH, nil
	}
	if targetW <= 0 || targetH <= 0 || (cfg.Width == targetW && cfg.Height == targetH) {
		return pngBytes, cfg.Width, cfg.Height, nil
	}
	src, err := png.Decode(bytes.NewReader(pngBytes))
	if err != nil {
		return pngBytes, cfg.Width, cfg.Height, nil
	}
	b := src.Bounds()
	dst := image.NewNRGBA(image.Rect(0, 0, targetW, targetH))
	sx := float64(b.Dx()) / float64(targetW)
	sy := float64(b.Dy()) / float64(targetH)
	for y := 0; y < targetH; y++ {
		srcY := min(b.Max.Y-1, b.Min.Y+int(float64(y)*sy))
		for x := 0; x < targetW; x++ {
			srcX := min(b.Max.X-1, b.Min.X+int(float64(x)*sx))
			r, g, bl, a := src.At(srcX, srcY).RGBA()
			dst.SetNRGBA(x, y, color.NRGBA{
				R: uint8(r >> 8),
				G: uint8(g >> 8),
				B: uint8(bl >> 8),
				A: uint8(a >> 8),
			})
		}
	}
	var out bytes.Buffer
	if err := png.Encode(&out, dst); err != nil {
		return pngBytes, cfg.Width, cfg.Height, err
	}
	return out.Bytes(), targetW, targetH, nil
}
