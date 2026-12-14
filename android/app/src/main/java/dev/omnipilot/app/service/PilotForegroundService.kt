package dev.omnipilot.app.service

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.view.KeyEvent
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import dev.omnipilot.app.BuildConfig
import dev.omnipilot.app.MainActivity
import dev.omnipilot.app.R
import dev.omnipilot.app.accessibility.ComboPlanner
import dev.omnipilot.app.accessibility.ComboRunner
import dev.omnipilot.app.accessibility.ComboStepExecutor
import dev.omnipilot.app.accessibility.GestureEngine
import dev.omnipilot.app.accessibility.KeyFallbackResult
import dev.omnipilot.app.accessibility.PilotAccessibilityService
import dev.omnipilot.app.capture.AudioBlockedException
import dev.omnipilot.app.capture.InternalAudioRecorder
import dev.omnipilot.app.capture.MediaProjectionRequiredException
import dev.omnipilot.app.capture.ScreenCaptureManager
import dev.omnipilot.app.files.FlavorStorageImpl
import dev.omnipilot.app.files.StorageBridge
import dev.omnipilot.app.files.StoragePermissionException
import dev.omnipilot.app.ime.KeyCodeMapper
import dev.omnipilot.app.ime.OmniPilotImeService
import dev.omnipilot.app.network.ConnectionState
import dev.omnipilot.app.network.ConnectionUiStatus
import dev.omnipilot.app.network.PilotWsClient
import dev.omnipilot.app.protocol.Capabilities
import dev.omnipilot.app.protocol.CmdErrorDto
import dev.omnipilot.app.protocol.ComboStepSpec
import dev.omnipilot.app.protocol.CommandValidator
import dev.omnipilot.app.protocol.DeviceStatusMsg
import dev.omnipilot.app.protocol.ErrorCodes
import dev.omnipilot.app.protocol.PermissionsState
import dev.omnipilot.app.protocol.ProtocolJson
import dev.omnipilot.app.protocol.ValidatedKey
import dev.omnipilot.app.security.HmacAuth
import dev.omnipilot.app.security.PausedByUserException
import dev.omnipilot.app.security.SafetyGate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import java.io.FileNotFoundException
import java.time.Instant
import kotlin.math.roundToInt
import kotlin.random.Random

class PilotForegroundService : Service() {

    companion object {
        const val ACTION_CONNECT = "dev.omnipilot.action.CONNECT"
        const val ACTION_DISCONNECT = "dev.omnipilot.action.DISCONNECT"
        const val ACTION_TOGGLE_PAUSE = "dev.omnipilot.action.TOGGLE_PAUSE"
        const val ACTION_GRANT_PROJECTION = "dev.omnipilot.action.GRANT_PROJECTION"
        const val ACTION_CONFIRM_DECISION = "dev.omnipilot.action.CONFIRM_DECISION"

        const val EXTRA_URL = "extra_url"
        const val EXTRA_ALLOW_INSECURE_WS = "extra_allow_insecure_ws"
        const val EXTRA_RESULT_CODE = "extra_result_code"
        const val EXTRA_RESULT_DATA = "extra_result_data"
        const val EXTRA_CONFIRM_ID = "extra_confirm_id"
        const val EXTRA_CONFIRM_APPROVED = "extra_confirm_approved"

        private const val CHANNEL_STATUS_ID = "omnipilot_status"
        private const val CHANNEL_CONFIRM_ID = "omnipilot_confirm"
        private const val NOTIFICATION_ID = 1001
        private const val CONFIRM_NOTIFICATION_ID = 1002

        private val _connectionStatus = MutableStateFlow(ConnectionUiStatus())
        val connectionStatus: StateFlow<ConnectionUiStatus> = _connectionStatus.asStateFlow()

        val storageBridge: StorageBridge = FlavorStorageImpl()

        fun startConnect(context: Context, url: String, allowInsecureWs: Boolean) {
            val intent = Intent(context, PilotForegroundService::class.java).apply {
                action = ACTION_CONNECT
                putExtra(EXTRA_URL, url)
                putExtra(EXTRA_ALLOW_INSECURE_WS, allowInsecureWs)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun sendDisconnect(context: Context) {
            val intent = Intent(context, PilotForegroundService::class.java).apply {
                action = ACTION_DISCONNECT
            }
            context.startService(intent)
        }

        fun sendTogglePause(context: Context) {
            val intent = Intent(context, PilotForegroundService::class.java).apply {
                action = ACTION_TOGGLE_PAUSE
            }
            context.startService(intent)
        }

        fun sendProjectionGrant(context: Context, resultCode: Int, data: Intent) {
            val intent = Intent(context, PilotForegroundService::class.java).apply {
                action = ACTION_GRANT_PROJECTION
                putExtra(EXTRA_RESULT_CODE, resultCode)
                putExtra(EXTRA_RESULT_DATA, data)
            }
            ContextCompat.startForegroundService(context, intent)
        }
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private lateinit var wsClient: PilotWsClient
    @Volatile
    private var isForegroundStarted = false

    override fun onCreate() {
        super.onCreate()
        createNotificationChannels()
        wsClient = PilotWsClient(this) { id, command, params, uploadedBytes ->
            executeRemoteCommand(id, command, params, uploadedBytes)
        }

        serviceScope.launch {
            wsClient.status.collectLatest { st ->
                _connectionStatus.value = st
                if (isForegroundStarted) {
                    updateNotification()
                }
                if (st.state == ConnectionState.CONNECTED) {
                    pushDeviceStatus()
                }
            }
        }
        serviceScope.launch {
            SafetyGate.isPaused.collectLatest {
                if (isForegroundStarted) {
                    updateNotification()
                }
                pushDeviceStatus()
            }
        }
        serviceScope.launch {
            OmniPilotImeService.isImeActive.collectLatest {
                pushDeviceStatus()
            }
        }
        serviceScope.launch {
            PilotAccessibilityService.isConnected.collectLatest {
                pushDeviceStatus()
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) {
            stopSelf()
            return START_NOT_STICKY
        }

        when (intent.action) {
            ACTION_CONNECT -> {
                startForegroundSafe(
                    includeProjection = ScreenCaptureManager.hasProjection.value,
                    includeMicIfGranted = true,
                )
                val url = intent.getStringExtra(EXTRA_URL).orEmpty()
                val allowInsecure = intent.getBooleanExtra(EXTRA_ALLOW_INSECURE_WS, false)
                wsClient.connect(url, allowInsecure)
            }

            ACTION_DISCONNECT -> {
                shutdownService()
            }

            ACTION_TOGGLE_PAUSE -> {
                val paused = SafetyGate.togglePaused()
                if (paused) {
                    SafetyGate.cancelPendingConfirmation()
                    cancelConfirmationNotification()
                }
                SafetyGate.recordLog(if (paused) "Paused by user" else "Resumed by user", true)
                if (isForegroundStarted) {
                    updateNotification()
                } else {
                    stopSelf()
                }
            }

            ACTION_GRANT_PROJECTION -> {
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val data = IntentCompat.getParcelableExtra(intent, EXTRA_RESULT_DATA, Intent::class.java)
                if (resultCode == Activity.RESULT_OK && data != null) {
                    startForegroundSafe(
                        includeProjection = true,
                        includeMicIfGranted = true,
                    )
                    ScreenCaptureManager.setProjectionGrant(this, resultCode, data)
                    val ok = ScreenCaptureManager.hasProjection.value
                    SafetyGate.recordLog(if (ok) "MediaProjection granted" else "MediaProjection grant failed", ok)
                } else if (!isForegroundStarted) {
                    startForegroundSafe(includeProjection = false, includeMicIfGranted = false)
                    stopSelf()
                }
            }

            ACTION_CONFIRM_DECISION -> {
                val confirmId = intent.getStringExtra(EXTRA_CONFIRM_ID).orEmpty()
                val approved = intent.getBooleanExtra(EXTRA_CONFIRM_APPROVED, false)
                SafetyGate.resolveConfirmation(confirmId, approved)
                cancelConfirmationNotification()
                if (!isForegroundStarted) {
                    stopSelf()
                }
            }

            else -> {
                if (!isForegroundStarted) {
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        SafetyGate.recordLog("Foreground service timeout reached; disconnecting", false)
        shutdownService()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            super.onTimeout(startId, fgsType)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        wsClient.disconnect(clearCredentials = true)
        ScreenCaptureManager.releaseProjection()
        SafetyGate.cancelPendingConfirmation()
        cancelConfirmationNotification()
        _connectionStatus.value = ConnectionUiStatus()
        isForegroundStarted = false
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun shutdownService() {
        wsClient.disconnect(clearCredentials = true)
        ScreenCaptureManager.releaseProjection()
        SafetyGate.cancelPendingConfirmation()
        cancelConfirmationNotification()
        _connectionStatus.value = ConnectionUiStatus()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        isForegroundStarted = false
        stopSelf()
    }

    private fun cancelConfirmationNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(CONFIRM_NOTIFICATION_ID)
    }

    private fun startForegroundSafe(includeProjection: Boolean, includeMicIfGranted: Boolean) {
        val notification = buildStatusNotification()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, 0)
            isForegroundStarted = true
            return
        }

        val micGranted = includeMicIfGranted &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

        var primaryType = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        if (includeProjection) {
            primaryType = primaryType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        }
        if (micGranted) {
            primaryType = primaryType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        }

        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, primaryType)
            isForegroundStarted = true
        } catch (se: SecurityException) {
            // Retry without optional microphone/projection types if background eligibility was denied on API 34+
            val fallbackType = if (includeProjection) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            try {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fallbackType)
                isForegroundStarted = true
            } catch (_: SecurityException) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
                isForegroundStarted = true
            }
        }
    }

    private fun createNotificationChannels() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val statusChannel = NotificationChannel(
            CHANNEL_STATUS_ID,
            getString(R.string.notification_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_channel_desc)
        }
        val confirmChannel = NotificationChannel(
            CHANNEL_CONFIRM_ID,
            getString(R.string.confirm_channel_name),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = getString(R.string.confirm_channel_desc)
        }
        nm.createNotificationChannel(statusChannel)
        nm.createNotificationChannel(confirmChannel)
    }

    private fun buildStatusNotification(): Notification {
        val status = _connectionStatus.value
        val paused = SafetyGate.isPaused.value
        val title = when {
            paused -> "OmniPilot Paused"
            status.state == ConnectionState.CONNECTED -> "OmniPilot Active — Connected to ${status.host ?: "server"}"
            status.state == ConnectionState.RECONNECTING -> "OmniPilot Reconnecting..."
            status.state == ConnectionState.CONNECTING || status.state == ConnectionState.AUTHENTICATING -> "OmniPilot Connecting..."
            else -> "OmniPilot Standby"
        }

        val openAppIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val pauseIntent = PendingIntent.getService(
            this,
            2,
            Intent(this, PilotForegroundService::class.java).setAction(ACTION_TOGGLE_PAUSE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val disconnectIntent = PendingIntent.getService(
            this,
            3,
            Intent(this, PilotForegroundService::class.java).setAction(ACTION_DISCONNECT),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        return NotificationCompat.Builder(this, CHANNEL_STATUS_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(if (paused) "Remote gestures & captures blocked" else "Tap Pause or Disconnect anytime")
            .setContentIntent(openAppIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, if (paused) "Resume" else "Pause", pauseIntent)
            .addAction(0, "Disconnect", disconnectIntent)
            .build()
    }

    @SuppressLint("MissingPermission")
    private fun updateNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildStatusNotification())
    }

    @SuppressLint("MissingPermission")
    private fun postConfirmationNotification(id: String, title: String, description: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val allowIntent = PendingIntent.getService(
            this,
            10,
            Intent(this, PilotForegroundService::class.java).apply {
                action = ACTION_CONFIRM_DECISION
                putExtra(EXTRA_CONFIRM_ID, id)
                putExtra(EXTRA_CONFIRM_APPROVED, true)
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val denyIntent = PendingIntent.getService(
            this,
            11,
            Intent(this, PilotForegroundService::class.java).apply {
                action = ACTION_CONFIRM_DECISION
                putExtra(EXTRA_CONFIRM_ID, id)
                putExtra(EXTRA_CONFIRM_APPROVED, false)
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_CONFIRM_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("OmniPilot Approval: $title")
            .setContentText(description)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .addAction(0, "Allow", allowIntent)
            .addAction(0, "Deny", denyIntent)
            .build()
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(CONFIRM_NOTIFICATION_ID, notif)
    }

    private fun isImeEffectivelyActive(): Boolean {
        return OmniPilotImeService.isImeActive.value || OmniPilotImeService.isImeSelected(this)
    }

    private fun collectPermissionsState(): PermissionsState {
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val audioOk = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        return PermissionsState(
            accessibility = PilotAccessibilityService.instance != null,
            mediaProjection = ScreenCaptureManager.hasProjection.value,
            storage = storageBridge.getStatus(this).granted,
            audioRecord = audioOk,
            notification = notifOk,
            imeEnabled = OmniPilotImeService.isImeEnabled(this),
            imeActive = isImeEffectivelyActive(),
        )
    }

    private fun getBatteryLevel(): Int {
        val bm = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        return bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
    }

    private fun pushDeviceStatus() {
        val screen = ScreenCaptureManager.getScreenInfo(this)
        val imeActive = isImeEffectivelyActive()
        val msg = DeviceStatusMsg(
            paused = SafetyGate.isPaused.value,
            permissions = collectPermissionsState(),
            screen = screen,
            activePackage = PilotAccessibilityService.instance?.getCurrentPackage(),
            batteryLevel = getBatteryLevel(),
            sdkInt = Build.VERSION.SDK_INT,
            deviceName = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
            appVersion = BuildConfig.VERSION_NAME,
            flavor = BuildConfig.FLAVOR_NAME,
            capabilities = Capabilities.android(imeActive = imeActive),
        )
        wsClient.sendDeviceStatus(msg)
    }

    private suspend fun executeRemoteCommand(
        id: String,
        command: String,
        params: JsonObject,
        uploadedBytes: ByteArray?,
    ) {
        if (SafetyGate.isPaused.value && command != "device_info") {
            SafetyGate.recordLog("$command blocked (paused)", false)
            wsClient.sendCommandResponse(
                id = id,
                ok = false,
                error = CmdErrorDto(ErrorCodes.ERR_PAUSED_BY_USER, "Remote control is paused on the Android device."),
            )
            return
        }

        try {
            val data: JsonElement = when (command) {
                "device_info" -> {
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val imeEnabled = OmniPilotImeService.isImeEnabled(this)
                    val imeSelected = OmniPilotImeService.isImeSelected(this)
                    val imeActive = isImeEffectivelyActive()
                    buildJsonObject {
                        put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
                        put("manufacturer", Build.MANUFACTURER)
                        put("model", Build.MODEL)
                        put("sdkInt", Build.VERSION.SDK_INT)
                        put("osVersion", Build.VERSION.RELEASE)
                        put("release", Build.VERSION.RELEASE)
                        put("flavor", BuildConfig.FLAVOR_NAME)
                        put("appVersion", BuildConfig.VERSION_NAME)
                        put("batteryLevel", getBatteryLevel())
                        put("activePackage", PilotAccessibilityService.instance?.getCurrentPackage() ?: "")
                        put("paused", SafetyGate.isPaused.value)
                        put("imeEnabled", imeEnabled)
                        put("imeSelected", imeSelected)
                        put("imeActive", imeActive)
                        put(
                            "capabilities",
                            ProtocolJson.json.encodeToJsonElement(
                                Capabilities.android(imeActive = imeActive),
                            ),
                        )
                        put("screen", ProtocolJson.json.encodeToJsonElement(screen))
                        put("permissions", ProtocolJson.json.encodeToJsonElement(collectPermissionsState()))
                    }
                }

                "ui_tree" -> {
                    val includeAll = if (params["includeAll"] == null || params["includeAll"] is JsonNull) {
                        SafetyGate.includeNonInteractiveNodes.value
                    } else {
                        CommandValidator.optBoolean(params, "includeAll", false)
                    }
                    val acc = requireAccessibility()
                    val elements = acc.dumpUiTree(includeAll)
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    buildJsonObject {
                        put("timestamp", Instant.now().toString())
                        put("screen", ProtocolJson.json.encodeToJsonElement(screen))
                        put("activePackage", acc.getCurrentPackage() ?: "")
                        put("elementCount", elements.size)
                        put("elements", ProtocolJson.json.encodeToJsonElement(elements))
                    }
                }

                "screenshot" -> {
                    val req = CommandValidator.parseScreenshot(params)
                    val acc = PilotAccessibilityService.instance
                    if ((req.includeUi || req.method == "accessibility") && acc == null) {
                        throw AccessibilityDisabledException()
                    }
                    val captured = ScreenCaptureManager.capturePng(this, req.method, acc)
                    val elements = if (req.includeUi && acc != null) {
                        acc.dumpUiTree(SafetyGate.includeNonInteractiveNodes.value)
                    } else {
                        emptyList()
                    }
                    val sha256 = HmacAuth.sha256Hex(captured.pngBytes)
                    val totalChunks = wsClient.sendBinaryPayload(
                        id = id,
                        kind = "screenshot",
                        mime = "image/png",
                        bytes = captured.pngBytes,
                        sha256 = sha256,
                    )
                    buildJsonObject {
                        put("timestamp", Instant.now().toString())
                        put("screen", ProtocolJson.json.encodeToJsonElement(captured.screen))
                        put("activePackage", acc?.getCurrentPackage() ?: "")
                        put("captureMethod", captured.method)
                        put("elementCount", elements.size)
                        put("elements", ProtocolJson.json.encodeToJsonElement(elements))
                        put("hasBinary", true)
                        put("totalChunks", totalChunks)
                        put("sha256", sha256)
                    }
                }

                "tap", "long_press" -> {
                    val req = CommandValidator.parseTap(params, isLongPress = command == "long_press")
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.tap(acc, req.x, req.y, req.durationMs, screen.width, screen.height, req.human, req.jitter)
                    buildJsonObject { put("dispatched", ok); put("x", req.x); put("y", req.y) }
                }

                "click" -> {
                    val req = CommandValidator.parseClick(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.click(
                        service = acc,
                        x = req.x,
                        y = req.y,
                        button = req.button,
                        clicks = req.clicks,
                        durationMs = req.durationMs,
                        screenWidth = screen.width,
                        screenHeight = screen.height,
                        human = req.human,
                        jitter = req.jitter,
                    )
                    buildJsonObject {
                        put("dispatched", ok)
                        put("x", req.x)
                        put("y", req.y)
                        put("button", req.button)
                        put("clicks", req.clicks)
                    }
                }

                "move" -> {
                    val req = CommandValidator.parseMove(params)
                    val acc = requireAccessibility()
                    val (ok, tx, ty) = executeMove(acc, req.x, req.y, req.waypoints)
                    buildJsonObject { put("dispatched", ok); put("x", tx); put("y", ty) }
                }

                "scroll" -> {
                    val req = CommandValidator.parseScroll(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.scroll(
                        service = acc,
                        x = req.x,
                        y = req.y,
                        direction = req.direction,
                        amount = req.amount,
                        dx = req.dx,
                        dy = req.dy,
                        durationMs = req.durationMs,
                        screenWidth = screen.width,
                        screenHeight = screen.height,
                        human = req.human,
                    )
                    buildJsonObject { put("dispatched", ok) }
                }

                "swipe" -> {
                    val req = CommandValidator.parseSwipe(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.swipe(
                        service = acc,
                        x1 = req.x1,
                        y1 = req.y1,
                        x2 = req.x2,
                        y2 = req.y2,
                        durationMs = req.durationMs,
                        screenWidth = screen.width,
                        screenHeight = screen.height,
                        human = req.human,
                        curve = req.curve,
                        jitter = req.jitter,
                        holdStartMs = req.holdStartMs,
                        holdEndMs = req.holdEndMs,
                    )
                    buildJsonObject { put("dispatched", ok) }
                }

                "pinch" -> {
                    val req = CommandValidator.parsePinch(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.pinch(acc, req.x, req.y, req.scale, req.spread, req.durationMs, screen.width, screen.height, req.human)
                    buildJsonObject { put("dispatched", ok); put("scale", req.scale) }
                }

                "gesture" -> {
                    val (strokes, segments) = CommandValidator.parseGesture(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    if (segments != null) {
                        val ok = GestureEngine.customGestureSegments(acc, segments, screen.width, screen.height)
                        buildJsonObject { put("dispatched", ok); put("segmentCount", segments.size) }
                    } else {
                        val ok = GestureEngine.customGesture(acc, strokes!!, screen.width, screen.height)
                        buildJsonObject { put("dispatched", ok); put("strokeCount", strokes.size) }
                    }
                }

                "multi_tap" -> {
                    val req = CommandValidator.parseMultiTap(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.multiTap(acc, req.points, req.durationMs, req.staggerMs, req.human, req.jitter, screen.width, screen.height)
                    buildJsonObject { put("dispatched", ok); put("fingerCount", req.points.size) }
                }

                "joystick" -> {
                    val req = CommandValidator.parseJoystick(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.joystick(
                        service = acc,
                        x = req.x,
                        y = req.y,
                        angleDeg = req.angle,
                        distance = req.distance,
                        dx = req.dx,
                        dy = req.dy,
                        waypoints = req.waypoints,
                        moveMs = req.moveMs,
                        holdMs = req.holdMs,
                        buttons = req.buttons,
                        human = req.human,
                        jitter = req.jitter,
                        screenWidth = screen.width,
                        screenHeight = screen.height,
                    )
                    buildJsonObject { put("dispatched", ok); put("buttonCount", req.buttons.size) }
                }

                "two_finger_swipe" -> {
                    val req = CommandValidator.parseTwoFingerSwipe(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.twoFingerSwipe(acc, req.x1, req.y1, req.x2, req.y2, req.spacing, req.durationMs, req.human, req.jitter, screen.width, screen.height)
                    buildJsonObject { put("dispatched", ok); put("spacing", req.spacing) }
                }

                "rotate" -> {
                    val req = CommandValidator.parseRotate(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val ok = GestureEngine.rotate(acc, req.x, req.y, req.angle, req.radius, req.startAngle, req.durationMs, req.human, screen.width, screen.height)
                    buildJsonObject { put("dispatched", ok); put("angle", req.angle) }
                }

                "combo" -> {
                    val repeat = CommandValidator.optInt(params, "repeat", 1, 20) ?: 1
                    val items = CommandValidator.parseCombo(params)
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val runResult = ComboRunner.execute(
                        items = items,
                        isPausedFlow = SafetyGate.isPaused,
                        executor = object : ComboStepExecutor {
                            override suspend fun executeStep(step: ComboStepSpec): Boolean {
                                return when (step.type) {
                                    "tap" -> GestureEngine.tap(
                                        acc,
                                        step.x!!,
                                        step.y!!,
                                        step.durationMs ?: 50L,
                                        screen.width,
                                        screen.height,
                                        step.human,
                                        step.jitter,
                                    )
                                    "click" -> {
                                        val btn = step.button ?: "left"
                                        GestureEngine.click(
                                            service = acc,
                                            x = step.x!!,
                                            y = step.y!!,
                                            button = btn,
                                            clicks = step.clicks ?: 1,
                                            durationMs = step.durationMs ?: if (btn == "right") 600L else 50L,
                                            screenWidth = screen.width,
                                            screenHeight = screen.height,
                                            human = step.human,
                                            jitter = step.jitter,
                                        )
                                    }
                                    "move" -> executeMove(
                                        acc,
                                        step.x,
                                        step.y,
                                        step.waypoints,
                                    ).first
                                    "scroll" -> GestureEngine.scroll(
                                        service = acc,
                                        x = step.x,
                                        y = step.y,
                                        direction = step.direction,
                                        amount = step.amount ?: 3,
                                        dx = step.dx,
                                        dy = step.dy,
                                        durationMs = step.durationMs ?: 200L,
                                        screenWidth = screen.width,
                                        screenHeight = screen.height,
                                        human = step.human,
                                    )
                                    "swipe" -> GestureEngine.swipe(
                                        service = acc,
                                        x1 = step.x1!!,
                                        y1 = step.y1!!,
                                        x2 = step.x2!!,
                                        y2 = step.y2!!,
                                        durationMs = step.durationMs ?: 300L,
                                        screenWidth = screen.width,
                                        screenHeight = screen.height,
                                        human = step.human,
                                        curve = step.curve,
                                        jitter = step.jitter,
                                        holdStartMs = step.holdStartMs ?: 0L,
                                        holdEndMs = step.holdEndMs ?: 0L,
                                    )
                                    "multi_tap" -> GestureEngine.multiTap(
                                        acc,
                                        step.points!!,
                                        step.durationMs ?: 50L,
                                        step.staggerMs,
                                        step.human,
                                        step.jitter,
                                        screen.width,
                                        screen.height,
                                    )
                                    "key" -> {
                                        val parsed = KeyCodeMapper.parseKeyCombo(step.key!!)
                                        executeKey(
                                            ValidatedKey(
                                                canonical = parsed.canonical,
                                                tokens = parsed.tokens,
                                                action = step.action ?: "press",
                                                repeat = step.repeat ?: 1,
                                                human = step.human,
                                            ),
                                        )
                                    }
                                    "type" -> {
                                        val effMode = (step.mode ?: "auto").lowercase()
                                        val effDelay = step.delayMs ?: when {
                                            effMode == "step" -> 35L
                                            effMode != "paste" && step.human -> 42L
                                            else -> 0L
                                        }
                                        executeType(
                                            text = step.text!!,
                                            clear = step.clear,
                                            submit = step.submit,
                                            mode = effMode,
                                            delayMs = effDelay,
                                            human = step.human,
                                        ).first
                                    }
                                    "joystick" -> GestureEngine.joystick(
                                        service = acc,
                                        x = step.x!!,
                                        y = step.y!!,
                                        angleDeg = step.angle,
                                        distance = step.distance,
                                        dx = step.dx,
                                        dy = step.dy,
                                        waypoints = step.waypoints,
                                        moveMs = step.moveMs,
                                        holdMs = step.holdMs ?: 500L,
                                        buttons = step.buttons ?: emptyList(),
                                        human = step.human,
                                        jitter = step.jitter,
                                        screenWidth = screen.width,
                                        screenHeight = screen.height,
                                    )
                                    else -> false
                                }
                            }
                        },
                    )
                    buildJsonObject {
                        put("completedSteps", runResult.completedSteps)
                        put("totalSteps", runResult.totalSteps)
                        put("repeat", repeat)
                        put("dispatched", runResult.allSucceeded)
                    }
                }

                "type" -> {
                    val req = CommandValidator.parseType(params)
                    val (ok, method) = executeType(
                        text = req.text,
                        clear = req.clear,
                        submit = req.submit,
                        mode = req.mode,
                        delayMs = req.delayMs,
                        human = req.human,
                    )
                    buildJsonObject {
                        put("typed", ok)
                        put("length", req.text.length)
                        put("mode", req.mode)
                        put("method", method)
                    }
                }

                "key" -> {
                    val req = CommandValidator.parseKey(params)
                    val ok = executeKey(req)
                    buildJsonObject {
                        put("performed", ok)
                        put("key", req.canonical)
                        put("action", req.action)
                        put("repeat", req.repeat)
                    }
                }

                "launch" -> {
                    val req = CommandValidator.parseLaunch(params)
                    val launchIntent = when {
                        req.component != null -> {
                            val cn = ComponentName.unflattenFromString(req.component)
                                ?: throw IllegalArgumentException("Invalid component format: ${req.component}")
                            Intent().setComponent(cn)
                        }
                        req.packageName != null -> resolveLaunchIntent(req.packageName)
                            ?: throw IllegalArgumentException("App not installed or not launchable: ${req.packageName}")
                        else -> throw IllegalArgumentException("launch requires packageName, component, or app")
                    }
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        (PilotAccessibilityService.instance ?: this).startActivity(launchIntent)
                    } catch (e: ActivityNotFoundException) {
                        throw IllegalArgumentException("Target activity not found: ${req.component ?: req.packageName}", e)
                    }
                    buildJsonObject { put("launched", req.component ?: req.packageName ?: "") }
                }

                "open_url" -> {
                    val url = CommandValidator.parseOpenUrl(params)
                    val uri = Uri.parse(url)
                    val viewIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    try {
                        (PilotAccessibilityService.instance ?: this).startActivity(viewIntent)
                    } catch (e: ActivityNotFoundException) {
                        throw IllegalArgumentException("No app available to open URL: $url", e)
                    }
                    buildJsonObject { put("opened", url) }
                }

                "clipboard" -> {
                    val req = CommandValidator.parseClipboard(params)
                    withContext(Dispatchers.Main) {
                        val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        if (req.action == "set") {
                            cb.setPrimaryClip(ClipData.newPlainText("omnipilot", req.text.orEmpty()))
                            buildJsonObject { put("updated", true) }
                        } else {
                            val text = cb.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)
                                ?.coerceToText(this@PilotForegroundService)?.toString().orEmpty()
                            buildJsonObject { put("text", text) }
                        }
                    }
                }

                "audio" -> {
                    val req = CommandValidator.parseAudio(params)
                    val capture = InternalAudioRecorder.recordWav(this, req.durationSec, req.source)
                    val sha256 = HmacAuth.sha256Hex(capture.wavBytes)
                    val totalChunks = wsClient.sendBinaryPayload(
                        id = id,
                        kind = "audio",
                        mime = "audio/wav",
                        bytes = capture.wavBytes,
                        sha256 = sha256,
                    )
                    buildJsonObject {
                        put("durationSec", capture.durationSec)
                        put("source", capture.source)
                        put("sampleRate", capture.sampleRate)
                        put("channels", capture.channels)
                        put("drmOrOptOutWarning", capture.drmOrOptOutWarning)
                        put("hasBinary", true)
                        put("totalChunks", totalChunks)
                        put("sha256", sha256)
                    }
                }

                "files.ls" -> {
                    val path = CommandValidator.optString(params, "path").orEmpty()
                    require('\u0000' !in path) { "path must not contain NUL byte." }
                    val entries = storageBridge.list(this, path)
                    buildJsonObject {
                        put("path", path)
                        put("entries", ProtocolJson.json.encodeToJsonElement(entries))
                    }
                }

                "files.read" -> {
                    val path = CommandValidator.requireString(params, "path")
                    require(path.isNotBlank() && '\u0000' !in path) { "files.read requires non-empty valid 'path'." }
                    val bytes = storageBridge.read(this, path)
                    val sha256 = HmacAuth.sha256Hex(bytes)
                    val totalChunks = wsClient.sendBinaryPayload(
                        id = id,
                        kind = "file_download",
                        mime = "application/octet-stream",
                        bytes = bytes,
                        sha256 = sha256,
                    )
                    buildJsonObject {
                        put("path", path)
                        put("byteLength", bytes.size)
                        put("hasBinary", true)
                        put("totalChunks", totalChunks)
                        put("sha256", sha256)
                    }
                }

                "files.write" -> {
                    val path = CommandValidator.requireString(params, "path")
                    require(path.isNotBlank() && '\u0000' !in path) { "files.write requires non-empty valid 'path'." }
                    val bytes = uploadedBytes ?: throw IllegalArgumentException("Missing binary upload payload for files.write")
                    val expectedSha = CommandValidator.optString(params, "sha256")
                    if (!expectedSha.isNullOrBlank()) {
                        val actualSha = HmacAuth.sha256Hex(bytes)
                        require(actualSha == expectedSha.lowercase()) {
                            "files.write SHA-256 checksum mismatch."
                        }
                    }
                    val approved = SafetyGate.requestConfirmationIfNeeded(
                        actionTitle = "Write File",
                        description = "Allow agent to write ${bytes.size} bytes to \"$path\"?",
                        onPromptDismissed = { cancelConfirmationNotification() },
                    ) { pending ->
                        postConfirmationNotification(pending.id, pending.actionTitle, pending.description)
                    }
                    if (!approved) {
                        throw UserDeniedException("User denied files.write to $path")
                    }
                    val written = storageBridge.write(this, path, bytes)
                    buildJsonObject { put("path", path); put("bytesWritten", written) }
                }

                "files.mkdir" -> {
                    val path = CommandValidator.requireString(params, "path")
                    require(path.isNotBlank() && '\u0000' !in path) { "files.mkdir requires non-empty valid 'path'." }
                    val created = storageBridge.mkdir(this, path)
                    buildJsonObject { put("path", path); put("created", created) }
                }

                "windows", "browser", "shell" -> {
                    throw UnsupportedOperationException(
                        "Desktop window/browser/shell commands are not supported on Android.",
                    )
                }

                else -> throw IllegalArgumentException("Unknown command: $command")
            }

            if (SafetyGate.isPaused.value && command != "device_info") {
                throw PausedByUserException()
            }
            SafetyGate.recordLog(command, true)
            wsClient.sendCommandResponse(id = id, ok = true, data = data)
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            val code = when (t) {
                is PausedByUserException -> ErrorCodes.ERR_PAUSED_BY_USER
                is AccessibilityDisabledException -> ErrorCodes.ERR_ACCESSIBILITY_DISABLED
                is MediaProjectionRequiredException -> ErrorCodes.ERR_MEDIA_PROJECTION_REQUIRED
                is AudioBlockedException -> ErrorCodes.ERR_AUDIO_BLOCKED_BY_APP
                is StoragePermissionException -> ErrorCodes.ERR_STORAGE_PERMISSION
                is UserDeniedException -> ErrorCodes.ERR_USER_DENIED
                is UnsupportedOperationException -> ErrorCodes.ERR_UNSUPPORTED
                is SerializationException,
                is IllegalArgumentException,
                is FileNotFoundException,
                is SecurityException,
                -> ErrorCodes.ERR_INVALID_PAYLOAD
                else -> ErrorCodes.ERR_INTERNAL
            }
            SafetyGate.recordLog("$command ($code)", false)
            wsClient.sendCommandResponse(
                id = id,
                ok = false,
                error = CmdErrorDto(code, t.message ?: "Command failed"),
            )
        }
    }

    private suspend fun executeMove(
        acc: PilotAccessibilityService,
        x: Int?,
        y: Int?,
        waypoints: List<List<Float>>?,
    ): Triple<Boolean, Int, Int> {
        val (tx, ty) = if (x != null && y != null) {
            x to y
        } else {
            val last = waypoints!!.last()
            last[0].roundToInt() to last[1].roundToInt()
        }
        val ok = withContext(Dispatchers.Main) { acc.focusNodeAt(tx, ty) }
        return Triple(ok, tx, ty)
    }

    private suspend fun executeType(
        text: String,
        clear: Boolean,
        submit: Boolean,
        mode: String,
        delayMs: Long,
        human: Boolean,
    ): Pair<Boolean, String> {
        val ime = OmniPilotImeService.instance
        val acc = PilotAccessibilityService.instance
        if (ime != null) {
            var hasIc = ime.hasInputConnection()
            if (!hasIc && acc != null) {
                val focused = withContext(Dispatchers.Main) { acc.ensureEditableFocused() }
                if (focused) {
                    delay(60L)
                    hasIc = ime.hasInputConnection()
                }
            }
            if (hasIc) {
                val imeOk = ime.typeTextViaIme(text, clear, submit, mode, delayMs, human)
                if (imeOk) return true to "ime"
            }
        }
        if (acc != null) {
            val accOk = acc.typeText(text, clear, submit, mode, delayMs, human)
            return accOk to "accessibility"
        }
        if (ime == null) {
            throw AccessibilityDisabledException()
        }
        return false to "ime"
    }

    private suspend fun executeKey(req: ValidatedKey): Boolean {
        val combo = req.toParsedCombo()
        val isSingle = combo.tokens.size == 1
        val singleToken = if (isSingle) combo.tokens[0] else null

        if (req.action == "press" && singleToken != null && singleToken in KeyCodeMapper.GLOBAL_ACTION_KEYS) {
            val acc = requireAccessibility()
            var ok = true
            for (idx in 0 until req.repeat) {
                if (SafetyGate.isPaused.value) throw PausedByUserException()
                val stepOk = withContext(Dispatchers.Main) {
                    acc.performNamedGlobalAction(singleToken)
                }
                if (!stepOk) ok = false
                if (idx < req.repeat - 1) {
                    val gap = if (req.human) Random.nextLong(25L, 65L) else 40L
                    if (!SafetyGate.awaitDelayUnlessPaused(gap)) throw PausedByUserException()
                }
            }
            return ok
        }

        if (singleToken != null && singleToken in KeyCodeMapper.MEDIA_KEYS) {
            return executeMediaKey(singleToken, req.action, req.repeat, req.human)
        }

        val ime = OmniPilotImeService.instance
        if (ime != null && ime.hasInputConnection()) {
            val imeOk = ime.sendKeyCombo(combo, req.action, req.repeat, req.human)
            if (imeOk) return true
        }

        val acc = PilotAccessibilityService.instance
            ?: throw UnsupportedOperationException(
                "Key/combo '${req.canonical}' requires OmniPilot Keyboard (IME) to be enabled and selected in Android Settings -> Keyboard.",
            )

        var allOk = true
        for (idx in 0 until req.repeat) {
            if (SafetyGate.isPaused.value) throw PausedByUserException()
            val fallbackRes = withContext(Dispatchers.Main) {
                acc.performKeyFallback(combo, req.action)
            }
            when (fallbackRes) {
                KeyFallbackResult.Unsupported -> {
                    throw UnsupportedOperationException(
                        "Key/combo '${req.canonical}' requires OmniPilot Keyboard (IME) to be enabled and selected in Android Settings -> Keyboard.",
                    )
                }
                is KeyFallbackResult.Executed -> {
                    if (!fallbackRes.performed) allOk = false
                }
            }
            if (idx < req.repeat - 1) {
                val gap = if (req.human) Random.nextLong(25L, 65L) else 40L
                if (!SafetyGate.awaitDelayUnlessPaused(gap)) throw PausedByUserException()
            }
        }
        return allOk
    }

    private suspend fun executeMediaKey(
        token: String,
        action: String,
        repeat: Int,
        human: Boolean,
    ): Boolean {
        val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        val keyCode = KeyCodeMapper.mapKeyCode(token) ?: return false
        for (idx in 0 until repeat) {
            if (SafetyGate.isPaused.value) throw PausedByUserException()
            when (token) {
                "VOLUME_UP", "VOLUME_DOWN", "VOLUME_MUTE" -> {
                    if (action != "up") {
                        val dir = when (token) {
                            "VOLUME_UP" -> AudioManager.ADJUST_RAISE
                            "VOLUME_DOWN" -> AudioManager.ADJUST_LOWER
                            else -> AudioManager.ADJUST_TOGGLE_MUTE
                        }
                        audioManager.adjustSuggestedStreamVolume(
                            dir,
                            AudioManager.USE_DEFAULT_STREAM_TYPE,
                            AudioManager.FLAG_SHOW_UI,
                        )
                    }
                }
                else -> {
                    val now = SystemClock.uptimeMillis()
                    if (action == "press" || action == "down") {
                        audioManager.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
                    }
                    if (action == "press" || action == "up") {
                        if (human && action == "press") {
                            if (!SafetyGate.awaitDelayUnlessPaused(Random.nextLong(12L, 35L))) {
                                throw PausedByUserException()
                            }
                        }
                        audioManager.dispatchMediaKeyEvent(
                            KeyEvent(now, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, keyCode, 0),
                        )
                    }
                }
            }
            if (idx < repeat - 1) {
                val gap = if (human) Random.nextLong(25L, 65L) else 40L
                if (!SafetyGate.awaitDelayUnlessPaused(gap)) throw PausedByUserException()
            }
        }
        return true
    }

    private fun resolveLaunchIntent(packageOrName: String): Intent? {
        packageManager.getLaunchIntentForPackage(packageOrName)?.let { return it }
        val query = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val activities = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            packageManager.queryIntentActivities(query, PackageManager.ResolveInfoFlags.of(0L))
        } else {
            @Suppress("DEPRECATION")
            packageManager.queryIntentActivities(query, 0)
        }
        val needle = packageOrName.trim()
        val exactMatch = activities.firstOrNull {
            it.loadLabel(packageManager).toString().equals(needle, ignoreCase = true)
        } ?: activities.firstOrNull {
            it.loadLabel(packageManager).toString().contains(needle, ignoreCase = true)
        }
        val pkg = exactMatch?.activityInfo?.packageName ?: return null
        return packageManager.getLaunchIntentForPackage(pkg)
    }

    private fun requireAccessibility(): PilotAccessibilityService {
        return PilotAccessibilityService.instance ?: throw AccessibilityDisabledException()
    }

    private class AccessibilityDisabledException : IllegalStateException("AccessibilityService is not enabled.")
    private class UserDeniedException(message: String) : SecurityException(message)
}
