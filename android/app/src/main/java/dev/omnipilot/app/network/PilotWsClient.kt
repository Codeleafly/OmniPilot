package dev.omnipilot.app.network

import android.content.Context
import android.os.Build
import dev.omnipilot.app.BuildConfig
import dev.omnipilot.app.ime.OmniPilotImeService
import dev.omnipilot.app.protocol.AuthResponseMsg
import dev.omnipilot.app.protocol.BinaryFrameCodec
import dev.omnipilot.app.protocol.BinaryFrameMetadata
import dev.omnipilot.app.protocol.Capabilities
import dev.omnipilot.app.protocol.CmdErrorDto
import dev.omnipilot.app.protocol.CmdResponseMsg
import dev.omnipilot.app.protocol.DeviceStatusMsg
import dev.omnipilot.app.protocol.ErrorCodes
import dev.omnipilot.app.protocol.ProtocolJson
import dev.omnipilot.app.protocol.WsEnvelope
import dev.omnipilot.app.security.HmacAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

enum class ConnectionState {
    DISCONNECTED,
    CONNECTING,
    AUTHENTICATING,
    CONNECTED,
    RECONNECTING,
}

data class ConnectionUiStatus(
    val state: ConnectionState = ConnectionState.DISCONNECTED,
    val host: String? = null,
    val errorMessage: String? = null,
    val latencyMs: Long? = null,
)

class PilotWsClient(
    private val context: Context,
    private val onCommandRequest: suspend (id: String, command: String, params: kotlinx.serialization.json.JsonObject, uploadedBytes: ByteArray?) -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val jobLock = Any()
    @Volatile
    private var commandJob = SupervisorJob()

    private fun cancelActiveCommands() {
        synchronized(jobLock) {
            commandJob.cancel()
            commandJob = SupervisorJob()
        }
    }

    private fun launchCommand(block: suspend () -> Unit) {
        synchronized(jobLock) {
            scope.launch(commandJob) {
                block()
            }
        }
    }
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private val _status = MutableStateFlow(ConnectionUiStatus())
    val status: StateFlow<ConnectionUiStatus> = _status.asStateFlow()

    @Volatile
    private var webSocket: WebSocket? = null
    private val socketGeneration = AtomicLong(0L)
    @Volatile
    private var shouldStayConnected = false
    @Volatile
    private var endpointUrl: String? = null
    @Volatile
    private var hostLabel: String? = null
    @Volatile
    private var pairingSecret: String? = null
    @Volatile
    private var sessionToken: String? = null
    @Volatile
    private var sessionSecret: String? = null
    private var reconnectAttempt = 0
    private var reconnectJob: Job? = null
    @Volatile
    private var authSentAtNanos: Long = 0L

    fun clearError() {
        _status.value = _status.value.copy(errorMessage = null)
    }

    private val incomingChunks = ConcurrentHashMap<String, MutableMap<Int, ByteArray>>()
    private val incomingTotals = ConcurrentHashMap<String, Int>()
    private val incomingExpectedSha = ConcurrentHashMap<String, String>()

    private fun getOrCreateDeviceId(): String {
        val prefs = context.getSharedPreferences("omnipilot_device", Context.MODE_PRIVATE)
        val existing = prefs.getString("device_id", null)
        if (!existing.isNullOrBlank()) return existing
        val created = UUID.randomUUID().toString()
        prefs.edit().putString("device_id", created).apply()
        return created
    }

    fun connect(rawUrl: String, allowInsecureWs: Boolean) {
        val parsed = try {
            HmacAuth.parseSmartUrl(rawUrl)
        } catch (t: Throwable) {
            _status.value = ConnectionUiStatus(
                state = ConnectionState.DISCONNECTED,
                errorMessage = t.message ?: "Invalid connection URL.",
            )
            return
        }

        if (parsed.isInsecureWs && !allowInsecureWs) {
            _status.value = ConnectionUiStatus(
                state = ConnectionState.DISCONNECTED,
                errorMessage = "Insecure ws:// is blocked. Enable 'Allow insecure ws://' or use wss://.",
            )
            return
        }

        disconnect(clearCredentials = true)
        shouldStayConnected = true
        endpointUrl = parsed.wsEndpointUrl
        hostLabel = parsed.host
        pairingSecret = parsed.pairingCode
        reconnectAttempt = 0

        openSocket()
    }

    fun disconnect(clearCredentials: Boolean = true) {
        shouldStayConnected = false
        socketGeneration.incrementAndGet()
        reconnectJob?.cancel()
        reconnectJob = null
        cancelActiveCommands()
        val oldWs = webSocket
        webSocket = null
        oldWs?.close(1000, "User disconnected")
        incomingChunks.clear()
        incomingTotals.clear()
        incomingExpectedSha.clear()
        if (clearCredentials) {
            pairingSecret = null
            sessionToken = null
            sessionSecret = null
        }
        _status.value = ConnectionUiStatus(state = ConnectionState.DISCONNECTED)
    }

    fun sendCommandResponse(
        id: String,
        ok: Boolean,
        data: JsonElement? = null,
        error: CmdErrorDto? = null,
    ) {
        val msg = CmdResponseMsg(id = id, ok = ok, data = data, error = error)
        webSocket?.send(ProtocolJson.json.encodeToString(msg))
    }

    fun sendBinaryPayload(
        id: String,
        kind: String,
        mime: String,
        bytes: ByteArray,
        sha256: String,
        chunkSize: Int = 512 * 1024,
    ): Int {
        val totalChunks = maxOf(1, (bytes.size + chunkSize - 1) / chunkSize)
        for (i in 0 until totalChunks) {
            val start = i * chunkSize
            val end = minOf(bytes.size, start + chunkSize)
            val slice = bytes.copyOfRange(start, end)
            val frame = BinaryFrameCodec.encode(
                BinaryFrameMetadata(
                    id = id,
                    kind = kind,
                    mime = mime,
                    chunkIndex = i,
                    totalChunks = totalChunks,
                    sha256 = sha256,
                ),
                slice,
            )
            webSocket?.send(frame.toByteString())
        }
        return totalChunks
    }

    fun sendDeviceStatus(statusMsg: DeviceStatusMsg) {
        if (_status.value.state == ConnectionState.CONNECTED) {
            webSocket?.send(ProtocolJson.json.encodeToString(statusMsg))
        }
    }

    fun getUploadedBytes(id: String): ByteArray? {
        val map = incomingChunks.remove(id) ?: return null
        val total = incomingTotals.remove(id) ?: map.size
        val expectedSha = incomingExpectedSha.remove(id)
        if (total <= 0 || map.size < total) return null
        val ordered = (0 until total).mapNotNull { map[it] }
        if (ordered.size < total) return null
        val totalSize = ordered.sumOf { it.size }
        val out = ByteArray(totalSize)
        var offset = 0
        for (chunk in ordered) {
            System.arraycopy(chunk, 0, out, offset, chunk.size)
            offset += chunk.size
        }
        if (!expectedSha.isNullOrBlank()) {
            val actualSha = HmacAuth.sha256Hex(out)
            require(actualSha == expectedSha.lowercase()) {
                "Uploaded payload SHA-256 checksum mismatch."
            }
        }
        return out
    }

    private fun openSocket() {
        val url = endpointUrl ?: return
        val gen = socketGeneration.incrementAndGet()
        _status.value = ConnectionUiStatus(
            state = if (reconnectAttempt > 0) ConnectionState.RECONNECTING else ConnectionState.CONNECTING,
            host = hostLabel,
        )

        val request = Request.Builder().url(url).build()
        val createdWs = client.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(ws: WebSocket, response: Response) {
                    if (gen != socketGeneration.get()) {
                        ws.close(1000, "Superseded")
                        return
                    }
                    webSocket = ws
                    _status.value = ConnectionUiStatus(
                        state = ConnectionState.AUTHENTICATING,
                        host = hostLabel,
                    )
                }

                override fun onMessage(ws: WebSocket, text: String) {
                    if (gen != socketGeneration.get()) return
                    handleTextMessage(ws, text)
                }

                override fun onMessage(ws: WebSocket, bytes: ByteString) {
                    if (gen != socketGeneration.get()) return
                    handleBinaryMessage(bytes.toByteArray())
                }

                override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                    ws.close(code, reason)
                }

                override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                    handleSocketTerminated(gen, code, reason)
                }

                override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                    handleSocketTerminated(gen, 1006, t.message ?: "Connection failed")
                }
            },
        )
        if (gen == socketGeneration.get() && shouldStayConnected) {
            webSocket = createdWs
        } else {
            createdWs.close(1000, "Superseded")
        }
    }

    private fun handleTextMessage(ws: WebSocket, text: String) {
        val envelope = runCatching { ProtocolJson.json.decodeFromString<WsEnvelope>(text) }.getOrNull() ?: return
        when (envelope.type) {
            "auth_challenge" -> {
                val nonce = envelope.nonce ?: return
                val serverTs = envelope.serverTs ?: return
                val secret = sessionSecret ?: pairingSecret
                if (secret.isNullOrBlank()) {
                    _status.value = ConnectionUiStatus(
                        state = ConnectionState.DISCONNECTED,
                        host = hostLabel,
                        errorMessage = "Missing pairing code or session credentials.",
                    )
                    shouldStayConnected = false
                    ws.close(4001, "No credentials")
                    return
                }
                val deviceId = getOrCreateDeviceId()
                val deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim()
                val hmac = HmacAuth.signChallenge(secret, nonce, deviceId, serverTs)
                val imeActive = OmniPilotImeService.isImeActive.value || OmniPilotImeService.isImeSelected(context)
                val reply = AuthResponseMsg(
                    deviceId = deviceId,
                    deviceName = deviceName,
                    sdkInt = Build.VERSION.SDK_INT,
                    osVersion = Build.VERSION.RELEASE ?: "",
                    appVersion = BuildConfig.VERSION_NAME,
                    capabilities = Capabilities.android(imeActive = imeActive),
                    hmac = hmac,
                )
                authSentAtNanos = System.nanoTime()
                ws.send(ProtocolJson.json.encodeToString(reply))
            }

            "auth_ok" -> {
                val token = envelope.sessionToken
                if (!token.isNullOrBlank()) {
                    sessionToken = token
                    sessionSecret = HmacAuth.deriveSessionSecret(token)
                    pairingSecret = null
                }
                val rttMs = if (authSentAtNanos > 0L) {
                    ((System.nanoTime() - authSentAtNanos) / 1_000_000L).coerceAtLeast(1L)
                } else {
                    null
                }
                authSentAtNanos = 0L
                reconnectAttempt = 0
                _status.value = ConnectionUiStatus(
                    state = ConnectionState.CONNECTED,
                    host = hostLabel,
                    latencyMs = rttMs,
                )
            }

            "auth_error" -> {
                shouldStayConnected = false
                _status.value = ConnectionUiStatus(
                    state = ConnectionState.DISCONNECTED,
                    host = hostLabel,
                    errorMessage = envelope.message ?: "Authentication failed (${envelope.code ?: ErrorCodes.ERR_AUTH_FAILED})",
                )
            }

            "ping" -> {
                ws.send("""{"type":"pong"}""")
            }

            "cmd_request" -> {
                val id = envelope.id ?: return
                val command = envelope.command ?: return
                val params = envelope.params ?: kotlinx.serialization.json.JsonObject(emptyMap())
                val uploadedResult = runCatching { getUploadedBytes(id) }
                launchCommand {
                    val uploaded = uploadedResult.getOrElse { err ->
                        sendCommandResponse(
                            id = id,
                            ok = false,
                            error = CmdErrorDto(ErrorCodes.ERR_INVALID_PAYLOAD, err.message ?: "Invalid upload payload"),
                        )
                        return@launchCommand
                    }
                    onCommandRequest(id, command, params, uploaded)
                }
            }
        }
    }

    private fun handleBinaryMessage(raw: ByteArray) {
        val decoded = runCatching { BinaryFrameCodec.decode(raw) }.getOrNull() ?: return
        val meta = decoded.metadata
        if (meta.chunkIndex < 0 || meta.totalChunks < 1 || meta.totalChunks > 100_000 || meta.chunkIndex >= meta.totalChunks) return
        val id = meta.id
        if (incomingChunks.size >= 64 && !incomingChunks.containsKey(id)) return
        val prevTotal = incomingTotals.putIfAbsent(id, meta.totalChunks)
        if (prevTotal != null && prevTotal != meta.totalChunks) {
            incomingChunks.remove(id)
            incomingTotals.remove(id)
            incomingExpectedSha.remove(id)
            return
        }
        if (!meta.sha256.isNullOrBlank()) {
            incomingExpectedSha[id] = meta.sha256
        }
        val map = incomingChunks.getOrPut(id) { ConcurrentHashMap() }
        map[meta.chunkIndex] = decoded.payload
    }

    private fun handleSocketTerminated(gen: Long, code: Int, reason: String) {
        if (gen != socketGeneration.get()) return
        webSocket = null
        cancelActiveCommands()
        incomingChunks.clear()
        incomingTotals.clear()
        incomingExpectedSha.clear()
        if (!shouldStayConnected || code == 4001 || code == 4003) {
            shouldStayConnected = false
            val currentErr = _status.value.errorMessage
            _status.value = ConnectionUiStatus(
                state = ConnectionState.DISCONNECTED,
                host = hostLabel,
                errorMessage = currentErr ?: reason.takeIf { it.isNotBlank() && code != 1000 },
            )
            return
        }

        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            val delayMs = minOf(15_000L, 1_000L * (1L shl minOf(4, reconnectAttempt)))
            reconnectAttempt += 1
            _status.value = ConnectionUiStatus(
                state = ConnectionState.RECONNECTING,
                host = hostLabel,
                errorMessage = "Reconnecting in ${delayMs / 1000}s ($reason)",
            )
            delay(delayMs)
            if (shouldStayConnected) {
                openSocket()
            }
        }
    }
}
