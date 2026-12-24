package dev.omnipilot.app.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

object ProtocolJson {
    val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }
}

object ErrorCodes {
    const val ERR_AUTH_FAILED = "ERR_AUTH_FAILED"
    const val ERR_DEVICE_OFFLINE = "ERR_DEVICE_OFFLINE"
    const val ERR_TARGET_NOT_FOUND = "ERR_TARGET_NOT_FOUND"
    const val ERR_AMBIGUOUS_TARGET = "ERR_AMBIGUOUS_TARGET"
    const val ERR_PAUSED_BY_USER = "ERR_PAUSED_BY_USER"
    const val ERR_USER_DENIED = "ERR_USER_DENIED"
    const val ERR_ACCESSIBILITY_DISABLED = "ERR_ACCESSIBILITY_DISABLED"
    const val ERR_MEDIA_PROJECTION_REQUIRED = "ERR_MEDIA_PROJECTION_REQUIRED"
    const val ERR_AUDIO_BLOCKED_BY_APP = "ERR_AUDIO_BLOCKED_BY_APP"
    const val ERR_STORAGE_PERMISSION = "ERR_STORAGE_PERMISSION"
    const val ERR_INVALID_PAYLOAD = "ERR_INVALID_PAYLOAD"
    const val ERR_UNKNOWN_COMMAND = "ERR_UNKNOWN_COMMAND"
    const val ERR_UNSUPPORTED = "ERR_UNSUPPORTED"
    const val ERR_TIMEOUT = "ERR_TIMEOUT"
    const val ERR_INTERNAL = "ERR_INTERNAL"
}

object Capabilities {
    val BASE_ANDROID = listOf(
        "screenshot",
        "ui_tree",
        "tap",
        "click",
        "move",
        "scroll",
        "swipe",
        "pinch",
        "multi_tap",
        "two_finger_swipe",
        "rotate",
        "joystick",
        "gesture",
        "combo",
        "type",
        "key",
        "hotkey",
        "launch",
        "open_url",
        "clipboard",
        "files",
        "audio",
        "observe",
        "wait_for",
        "workflow",
        "action_status",
        "screen_keep_awake",
        "draw",
        "region_hash",
        "fill_form",
        "highlight",
    )

    fun android(imeActive: Boolean = false): List<String> {
        return if (imeActive) BASE_ANDROID + "ime" else BASE_ANDROID
    }
}

@Serializable
data class WsEnvelope(
    val type: String,
    val nonce: String? = null,
    val serverTs: Long? = null,
    val sessionToken: String? = null,
    val code: String? = null,
    val message: String? = null,
    val id: String? = null,
    val command: String? = null,
    val params: JsonObject? = null,
)

@Serializable
data class AuthResponseMsg(
    val type: String = "auth_response",
    val deviceId: String,
    val deviceName: String,
    val platform: String = "android",
    val sdkInt: Int,
    val osVersion: String? = null,
    val appVersion: String,
    val capabilities: List<String> = Capabilities.BASE_ANDROID,
    val hmac: String,
)

@Serializable
data class CmdErrorDto(
    val code: String,
    val message: String,
)

@Serializable
data class CmdResponseMsg(
    val type: String = "cmd_response",
    val id: String,
    val ok: Boolean,
    val data: JsonElement? = null,
    val error: CmdErrorDto? = null,
)

@Serializable
data class ScreenInfo(
    val width: Int,
    val height: Int,
    val densityDpi: Int,
    val rotation: Int,
)

@Serializable
data class PermissionsState(
    val accessibility: Boolean,
    val mediaProjection: Boolean,
    val storage: Boolean,
    val audioRecord: Boolean,
    val notification: Boolean,
    val imeEnabled: Boolean = false,
    val imeActive: Boolean = false,
)

@Serializable
data class DeviceStatusMsg(
    val type: String = "device_status",
    val paused: Boolean,
    val permissions: PermissionsState,
    val screen: ScreenInfo,
    val activePackage: String?,
    val batteryLevel: Int,
    val platform: String = "android",
    val sdkInt: Int,
    val deviceName: String,
    val appVersion: String,
    val flavor: String,
    val capabilities: List<String> = Capabilities.BASE_ANDROID,
)

@Serializable
data class BoundsDto(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
)

@Serializable
data class PointDto(
    val x: Int,
    val y: Int,
)

@Serializable
data class UiElementDto(
    val index: Int,
    val text: String,
    val contentDesc: String,
    val resourceId: String,
    val className: String,
    val bounds: BoundsDto,
    val center: PointDto,
    val clickable: Boolean,
    val longClickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val checkable: Boolean,
    val checked: Boolean,
    val focused: Boolean,
    val enabled: Boolean,
)

@Serializable
data class GestureStrokeSpec(
    val points: List<List<Float>>,
    val startMs: Long = 0L,
    val durationMs: Long = 300L,
    val smooth: Boolean = false,
    val willContinue: Boolean = false,
    val id: String? = null,
    val continuesFrom: String? = null,
)

@Serializable
data class GestureSegmentSpec(
    val strokes: List<GestureStrokeSpec>,
)

@Serializable
data class JoystickButtonSpec(
    val x: Int,
    val y: Int,
    val atMs: Long = 0L,
    val durationMs: Long = 50L,
)

@Serializable
data class ComboStepSpec(
    val type: String,
    val x: Int? = null,
    val y: Int? = null,
    val x1: Int? = null,
    val y1: Int? = null,
    val x2: Int? = null,
    val y2: Int? = null,
    val button: String? = null,
    val clicks: Int? = null,
    val direction: String? = null,
    val amount: Int? = null,
    val durationMs: Long? = null,
    val holdStartMs: Long? = null,
    val holdEndMs: Long? = null,
    val human: Boolean = false,
    val jitter: Int? = null,
    val curve: Int? = null,
    val points: List<List<Float>>? = null,
    val staggerMs: Long = 0L,
    val key: String? = null,
    val action: String? = null,
    val repeat: Int? = null,
    val text: String? = null,
    val clear: Boolean = false,
    val submit: Boolean = false,
    val mode: String? = null,
    val delayMs: Long? = null,
    val angle: Double? = null,
    val distance: Int? = null,
    val dx: Int? = null,
    val dy: Int? = null,
    val waypoints: List<List<Float>>? = null,
    val moveMs: Long? = null,
    val holdMs: Long? = null,
    val buttons: List<JoystickButtonSpec>? = null,
)

@Serializable
data class BinaryFrameMetadata(
    val id: String,
    val kind: String,
    val mime: String = "application/octet-stream",
    val chunkIndex: Int = 0,
    val totalChunks: Int = 1,
    val sha256: String? = null,
)

data class DecodedBinaryFrame(
    val metadata: BinaryFrameMetadata,
    val payload: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is DecodedBinaryFrame) return false
        return metadata == other.metadata && payload.contentEquals(other.payload)
    }

    override fun hashCode(): Int = 31 * metadata.hashCode() + payload.contentHashCode()
}

object BinaryFrameCodec {
    private const val MAX_META_BYTES = 1024 * 1024

    fun encode(metadata: BinaryFrameMetadata, payload: ByteArray): ByteArray {
        val metaBytes = ProtocolJson.json.encodeToString(metadata).toByteArray(Charsets.UTF_8)
        require(metaBytes.size in 1..MAX_META_BYTES) { "Invalid binary metadata size: ${metaBytes.size}" }
        val buf = ByteBuffer.allocate(4 + metaBytes.size + payload.size).order(ByteOrder.BIG_ENDIAN)
        buf.putInt(metaBytes.size)
        buf.put(metaBytes)
        buf.put(payload)
        return buf.array()
    }

    fun decode(frame: ByteArray): DecodedBinaryFrame {
        require(frame.size >= 4) { "Binary frame shorter than 4 bytes" }
        val buf = ByteBuffer.wrap(frame).order(ByteOrder.BIG_ENDIAN)
        val metaLen = buf.int
        require(metaLen in 1..MAX_META_BYTES && 4 + metaLen <= frame.size) {
            "Invalid binary metadata length: $metaLen"
        }
        val metaBytes = ByteArray(metaLen)
        buf.get(metaBytes)
        val payload = ByteArray(frame.size - 4 - metaLen)
        buf.get(payload)
        val meta = ProtocolJson.json.decodeFromString<BinaryFrameMetadata>(String(metaBytes, Charsets.UTF_8))
        return DecodedBinaryFrame(meta, payload)
    }
}
