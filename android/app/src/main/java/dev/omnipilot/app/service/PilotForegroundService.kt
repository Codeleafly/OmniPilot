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
import dev.omnipilot.app.protocol.ScreenInfo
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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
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

        private val _keepAwakeMode = MutableStateFlow("none")
        val keepAwakeMode: StateFlow<String> = _keepAwakeMode.asStateFlow()

        @Volatile
        private var activeInstance: PilotForegroundService? = null

        val storageBridge: StorageBridge = FlavorStorageImpl()

        fun clearConnectionError() {
            val inst = activeInstance
            if (inst != null && inst.isClientInitialized()) {
                inst.wsClient.clearError()
            } else {
                _connectionStatus.value = _connectionStatus.value.copy(errorMessage = null)
            }
        }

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
    private lateinit var keepAwake: KeepAwakeManager
    private val actionIdCache = ActionIdCache()
    @Volatile
    private var lastObservedRefs: Map<String, dev.omnipilot.app.protocol.PointDto> = emptyMap()
    @Volatile
    private var isForegroundStarted = false
    @Volatile
    private var preserveErrorOnDestroy = false

    private fun isClientInitialized(): Boolean = ::wsClient.isInitialized

    private fun syncKeepAwakeMode() {
        val st = keepAwake.status()
        val mode = (st["mode"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: "none"
        _keepAwakeMode.value = mode
    }

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        keepAwake = KeepAwakeManager(
            this,
            object : KeepAwakeOverlayBridge {
                override fun setEnabled(enabled: Boolean): Boolean {
                    return PilotAccessibilityService.instance?.setKeepAwakeOverlay(enabled) ?: false
                }

                override fun isAttached(): Boolean {
                    return PilotAccessibilityService.instance?.isKeepAwakeOverlayAttached == true
                }

                override fun isActiveOrPending(): Boolean {
                    return PilotAccessibilityService.instance?.isKeepAwakeOverlayActiveOrPending() == true
                }
            },
        )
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
                    if (!SafetyGate.isPaused.value) {
                        keepAwake.acquire(timeoutMin = 10)
                    }
                    syncKeepAwakeMode()
                    pushDeviceStatus()
                } else if (st.state == ConnectionState.DISCONNECTED) {
                    keepAwake.releaseAll()
                    syncKeepAwakeMode()
                }
            }
        }
        serviceScope.launch {
            SafetyGate.isPaused.collectLatest { paused ->
                if (paused) {
                    keepAwake.releaseAll()
                }
                syncKeepAwakeMode()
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
                keepAwake.syncOverlay()
                syncKeepAwakeMode()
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
                preserveErrorOnDestroy = false
                startForegroundSafe(
                    includeProjection = ScreenCaptureManager.hasProjection.value,
                    includeMicIfGranted = true,
                )
                val url = intent.getStringExtra(EXTRA_URL).orEmpty()
                val allowInsecure = intent.getBooleanExtra(EXTRA_ALLOW_INSECURE_WS, false)
                wsClient.connect(url, allowInsecure)
                val afterConnect = wsClient.status.value
                if (afterConnect.state == ConnectionState.DISCONNECTED && !afterConnect.errorMessage.isNullOrBlank()) {
                    preserveErrorOnDestroy = true
                    _connectionStatus.value = afterConnect
                    SafetyGate.recordLog("Connect blocked", false)
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                    isForegroundStarted = false
                    stopSelf()
                }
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
        val preservedStatus = if (preserveErrorOnDestroy) _connectionStatus.value else ConnectionUiStatus()
        serviceScope.cancel()
        keepAwake.releaseAll()
        _keepAwakeMode.value = "none"
        wsClient.disconnect(clearCredentials = true)
        ScreenCaptureManager.releaseProjection()
        SafetyGate.cancelPendingConfirmation()
        cancelConfirmationNotification()
        _connectionStatus.value = preservedStatus
        isForegroundStarted = false
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onDestroy()
    }

    private fun shutdownService() {
        preserveErrorOnDestroy = false
        keepAwake.releaseAll()
        _keepAwakeMode.value = "none"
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

        if (command != "device_info" && command != "action_status") {
            keepAwake.renewIfActive(timeoutMin = 10)
        }
        val actionId = SuperfastSupport.optActionId(params)
        if (actionId != null && command != "action_status") {
            val cached = actionIdCache.get(actionId)
            if (cached != null) {
                if (cached.status == "executed" && cached.data != null) {
                    wsClient.sendCommandResponse(id = id, ok = true, data = cached.data)
                    return
                }
                if (cached.status == "failed") {
                    wsClient.sendCommandResponse(
                        id = id,
                        ok = false,
                        error = CmdErrorDto(cached.errorCode ?: ErrorCodes.ERR_INTERNAL, cached.errorMessage ?: "Cached action failed"),
                    )
                    return
                }
            }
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
                        put("screenOn", keepAwake.isScreenOn())
                        put("keyguardLocked", keepAwake.isKeyguardLocked())
                        put("keepAwake", keepAwake.status())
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

                "action_status" -> {
                    val aid = CommandValidator.requireString(params, "actionId")
                    val cached = actionIdCache.get(aid)
                    buildJsonObject {
                        put("actionId", aid)
                        put("status", cached?.status ?: "unknown")
                        cached?.data?.let { put("result", it) }
                        if (cached?.errorCode != null || cached?.errorMessage != null) {
                            put(
                                "error",
                                buildJsonObject {
                                    put("code", cached.errorCode ?: ErrorCodes.ERR_INTERNAL)
                                    put("message", cached.errorMessage ?: "Command failed")
                                },
                            )
                        }
                        cached?.timestamp?.let { put("timestamp", it) }
                    }
                }

                "screen_keep_awake" -> {
                    val act = CommandValidator.requireString(params, "action")
                    val res = when (act) {
                        "on" -> {
                            val mins = CommandValidator.optInt(params, "timeoutMin", 1, 120) ?: 10
                            keepAwake.acquire(mins)
                        }
                        "off" -> keepAwake.release()
                        "status" -> keepAwake.status()
                        else -> throw IllegalArgumentException("screen_keep_awake action must be on, off, or status.")
                    }
                    syncKeepAwakeMode()
                    res
                }

                "observe" -> {
                    val acc = requireAccessibility()
                    val includeAll = CommandValidator.optBoolean(params, "includeAll", false)
                    val compact = !includeAll && CommandValidator.optBoolean(params, "compact", true)
                    val interactiveOnly = CommandValidator.optBoolean(params, "interactiveOnly", false)
                    val maxElements = (CommandValidator.optInt(params, "maxElements", 1, 500) ?: 200)
                    val elements = acc.dumpUiTree(includeAll)
                    val activePkg = acc.getCurrentPackage() ?: ""
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val (compactArr, refMap) = SuperfastSupport.buildCompactElementsJson(
                        elements,
                        maxElements = maxElements,
                        compact = compact,
                        interactiveOnly = interactiveOnly,
                    )
                    lastObservedRefs = refMap
                    val hash = SuperfastSupport.computeObservationHash(activePkg, elements)
                    val shotMode = CommandValidator.optString(params, "screenshot") ?: "none"
                    var hasBinary = false
                    var totalChunks = 0
                    var sha = ""
                    var transformJson: JsonObject? = null
                    if (shotMode == "thumb" || shotMode == "full") {
                        runCatching {
                            val cap = ScreenCaptureManager.capturePng(this, "auto", acc)
                            val transformed = if (shotMode == "thumb") {
                                SuperfastSupport.transformScreenshot(cap.pngBytes, 360, 72, "jpeg", null)
                            } else {
                                SuperfastSupport.TransformedImage(cap.pngBytes, "image/png", null)
                            }
                            sha = HmacAuth.sha256Hex(transformed.bytes)
                            totalChunks = wsClient.sendBinaryPayload(id, "screenshot", transformed.mime, transformed.bytes, sha)
                            transformJson = transformed.transform
                            hasBinary = true
                        }
                    }
                    buildJsonObject {
                        put("timestamp", Instant.now().toString())
                        put("screen", ProtocolJson.json.encodeToJsonElement(screen))
                        put("activePackage", activePkg)
                        put("screenOn", keepAwake.isScreenOn())
                        put("keyguardLocked", keepAwake.isKeyguardLocked())
                        put("keepAwake", keepAwake.status())
                        put("elementCount", compactArr.size)
                        put("totalCount", elements.size)
                        put("elements", compactArr)
                        put("hash", hash)
                        if (hasBinary) {
                            put("hasBinary", true)
                            put("totalChunks", totalChunks)
                            put("sha256", sha)
                            transformJson?.let { put("captureTransform", it) }
                        }
                    }
                }

                "wait_for" -> {
                    val acc = requireAccessibility()
                    val timeoutMs = (CommandValidator.optInt(params, "timeoutMs", 100, 300_000) ?: 15_000).toLong()
                    val startMs = SystemClock.elapsedRealtime()
                    var matched = false
                    var lastElements = acc.dumpUiTree(false)
                    var lastPkg = acc.getCurrentPackage() ?: ""
                    while (true) {
                        if (SafetyGate.isPaused.value) throw PausedByUserException()
                        lastElements = acc.dumpUiTree(false)
                        lastPkg = acc.getCurrentPackage() ?: ""
                        if (SuperfastSupport.matchesWaitConditions(lastPkg, lastElements, params)) {
                            matched = true
                            break
                        }
                        val elapsed = SystemClock.elapsedRealtime() - startMs
                        if (elapsed >= timeoutMs) break
                        val prevSeq = acc.uiEventSeq.value
                        val sliceEnd = SystemClock.elapsedRealtime() + 120L.coerceAtMost(timeoutMs - elapsed)
                        while (SystemClock.elapsedRealtime() < sliceEnd && acc.uiEventSeq.value == prevSeq) {
                            delay(25L)
                        }
                    }
                    val (compactArr, refMap) = SuperfastSupport.buildCompactElementsJson(lastElements, 200)
                    lastObservedRefs = refMap
                    buildJsonObject {
                        put("found", matched)
                        put("elapsedMs", SystemClock.elapsedRealtime() - startMs)
                        put(
                            "lastSeen",
                            buildJsonObject {
                                put("activePackage", lastPkg)
                                put("elements", compactArr)
                                put("hash", SuperfastSupport.computeObservationHash(lastPkg, lastElements))
                            },
                        )
                    }
                }

                "workflow" -> {
                    val acc = requireAccessibility()
                    val stepsArr = params["steps"] as? kotlinx.serialization.json.JsonArray
                        ?: throw IllegalArgumentException("workflow requires non-empty 'steps' array.")
                    val stopOnError = CommandValidator.optBoolean(params, "stopOnError", true)
                    val finalObserve = CommandValidator.optBoolean(params, "finalObserve", true)
                    val keepMin = CommandValidator.optInt(params, "keepScreenOnMinutes", 0, 120) ?: 0
                    if (keepMin > 0) keepAwake.acquire(keepMin)
                    try {
                        val stepResults = mutableListOf<JsonElement>()
                        var stoppedAt: Int? = null
                        val screen = ScreenCaptureManager.getScreenInfo(this)
                        for ((idx, rawEl) in stepsArr.withIndex()) {
                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                            val stepObj = rawEl as? JsonObject
                                ?: throw IllegalArgumentException("workflow steps[$idx] must be an object.")
                            val stepType = CommandValidator.requireString(stepObj, "type")
                            val t0 = SystemClock.elapsedRealtime()
                            val stepAid = SuperfastSupport.optActionId(stepObj)
                            try {
                                when (stepType) {
                                    "wait_ms" -> {
                                        val dur = (CommandValidator.optInt(stepObj, "durationMs", 1, 60_000) ?: 100).toLong()
                                        if (!SafetyGate.awaitDelayUnlessPaused(dur)) throw PausedByUserException()
                                    }
                                    "tap", "tap_selector" -> {
                                        val sel = SuperfastSupport.optSelector(stepObj)
                                        if (sel != null) {
                                            when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                                                is SelectorResolveResult.Matched -> GestureEngine.tap(acc, r.center.x, r.center.y, 50L, screen.width, screen.height, false, null)
                                                is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                                                is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                                            }
                                        } else {
                                            val req = CommandValidator.parseTap(stepObj, false)
                                            GestureEngine.tap(acc, req.x, req.y, req.durationMs, screen.width, screen.height, req.human, req.jitter)
                                        }
                                    }
                                    "long_press" -> {
                                        val sel = SuperfastSupport.optSelector(stepObj)
                                        if (sel != null) {
                                            val dur = (CommandValidator.optInt(stepObj, "durationMs", 1, 60_000) ?: 600).toLong()
                                            when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                                                is SelectorResolveResult.Matched -> GestureEngine.tap(acc, r.center.x, r.center.y, dur, screen.width, screen.height, false, null)
                                                is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                                                is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                                            }
                                        } else {
                                            val req = CommandValidator.parseTap(stepObj, true)
                                            GestureEngine.tap(acc, req.x, req.y, req.durationMs, screen.width, screen.height, req.human, req.jitter)
                                        }
                                    }
                                    "click" -> {
                                        val req = CommandValidator.parseClick(stepObj)
                                        GestureEngine.click(acc, req.x, req.y, req.button, req.clicks, req.durationMs, screen.width, screen.height, req.human, req.jitter)
                                    }
                                    "move" -> {
                                        val req = CommandValidator.parseMove(stepObj)
                                        executeMove(acc, req.x, req.y, req.waypoints)
                                    }
                                    "type", "type_selector" -> {
                                        val sel = SuperfastSupport.optSelector(stepObj)
                                        var targetX: Int? = null
                                        var targetY: Int? = null
                                        var targetFocusConfirmed = true
                                        if (sel != null) {
                                            when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                                                is SelectorResolveResult.Matched -> {
                                                    targetX = r.center.x
                                                    targetY = r.center.y
                                                    targetFocusConfirmed = focusAndWaitEditable(acc, r.center.x, r.center.y, screen)
                                                }
                                                is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                                                is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                                            }
                                        }
                                        val req = CommandValidator.parseType(stepObj)
                                        executeType(
                                            text = req.text,
                                            clear = req.clear,
                                            submit = req.submit,
                                            mode = req.mode,
                                            delayMs = req.delayMs,
                                            human = req.human,
                                            targetX = targetX,
                                            targetY = targetY,
                                            targetFocusConfirmed = targetFocusConfirmed,
                                        )
                                    }
                                    "key", "hotkey" -> {
                                        val req = CommandValidator.parseKey(stepObj)
                                        executeKey(req)
                                    }
                                    "wait_for" -> {
                                        val wt = (CommandValidator.optInt(stepObj, "timeoutMs", 100, 300_000) ?: 15_000).toLong()
                                        val ws = SystemClock.elapsedRealtime()
                                        var ok = false
                                        while (true) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            if (SuperfastSupport.matchesWaitConditions(acc.getCurrentPackage() ?: "", acc.dumpUiTree(false), stepObj)) {
                                                ok = true
                                                break
                                            }
                                            val elapsed = SystemClock.elapsedRealtime() - ws
                                            if (elapsed >= wt) break
                                            val prevSeq = acc.uiEventSeq.value
                                            val sliceEnd = SystemClock.elapsedRealtime() + 120L.coerceAtMost(wt - elapsed)
                                            while (SystemClock.elapsedRealtime() < sliceEnd && acc.uiEventSeq.value == prevSeq) {
                                                if (SafetyGate.isPaused.value) throw PausedByUserException()
                                                delay(25L)
                                            }
                                        }
                                        if (!ok) throw TimeoutStepException("wait_for step[$idx] timed out.")
                                    }
                                    "launch" -> {
                                        val req = CommandValidator.parseLaunch(stepObj)
                                        val intent = when {
                                            !req.component.isNullOrBlank() -> {
                                                val comp = ComponentName.unflattenFromString(req.component)
                                                    ?: throw IllegalArgumentException("Invalid component '${req.component}'.")
                                                Intent().setComponent(comp)
                                            }
                                            !req.packageName.isNullOrBlank() -> resolveLaunchIntent(req.packageName)
                                                ?: throw ActivityNotFoundException("App not found: ${req.packageName}")
                                            else -> throw IllegalArgumentException("launch requires packageName or component.")
                                        }
                                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        startActivity(intent)
                                    }
                                    "open_url" -> {
                                        val url = CommandValidator.parseOpenUrl(stepObj)
                                        val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                        }
                                        (PilotAccessibilityService.instance ?: this).startActivity(viewIntent)
                                    }
                                    "clipboard" -> {
                                        val req = CommandValidator.parseClipboard(stepObj)
                                        withContext(Dispatchers.Main) {
                                            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                            if (req.action == "set") {
                                                cb.setPrimaryClip(ClipData.newPlainText("omnipilot", req.text.orEmpty()))
                                            }
                                        }
                                    }
                                    "scroll" -> {
                                        val req = CommandValidator.parseScroll(stepObj)
                                        GestureEngine.scroll(acc, req.x, req.y, req.direction, req.amount, req.dx, req.dy, req.durationMs, screen.width, screen.height, req.human)
                                    }
                                    "swipe" -> {
                                        val req = CommandValidator.parseSwipe(stepObj)
                                        GestureEngine.swipe(acc, req.x1, req.y1, req.x2, req.y2, req.durationMs, screen.width, screen.height, req.human, req.curve, req.jitter, req.holdStartMs, req.holdEndMs)
                                    }
                                    "observe" -> {
                                        val els = acc.dumpUiTree(false)
                                        val (_, rMap) = SuperfastSupport.buildCompactElementsJson(els, 200)
                                        lastObservedRefs = rMap
                                    }
                                    "screenshot", "capture_series" -> {
                                        val sReq = CommandValidator.parseScreenshot(stepObj)
                                        val cap = ScreenCaptureManager.capturePng(this, sReq.method, acc)
                                        val maxW = CommandValidator.optInt(stepObj, "maxWidth", 64, 4096)
                                        val q = CommandValidator.optInt(stepObj, "quality", 1, 100)
                                        val f = CommandValidator.optString(stepObj, "format")
                                        val tr = SuperfastSupport.transformScreenshot(cap.pngBytes, maxW, q, f, null)
                                        val sha = HmacAuth.sha256Hex(tr.bytes)
                                        wsClient.sendBinaryPayload(id, "screenshot", tr.mime, tr.bytes, sha)
                                    }
                                    "draw" -> {
                                        val strokes = SuperfastSupport.parseDrawStrokes(stepObj)
                                        val batchSize = (CommandValidator.optInt(stepObj, "batchSize", 1, 10) ?: 8)
                                        val gapMs = (CommandValidator.optInt(stepObj, "gapMs", 0, 500) ?: 12).toLong()
                                        for (chunkStart in strokes.indices step batchSize) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            val chunkEnd = (chunkStart + batchSize).coerceAtMost(strokes.size)
                                            for (s in strokes.subList(chunkStart, chunkEnd)) {
                                                if (SafetyGate.isPaused.value) throw PausedByUserException()
                                                GestureEngine.customGesture(acc, listOf(s), screen.width, screen.height)
                                            }
                                            if (gapMs > 0L && chunkEnd < strokes.size) {
                                                if (!SafetyGate.awaitDelayUnlessPaused(gapMs)) throw PausedByUserException()
                                            }
                                        }
                                    }
                                    "dismiss_keyboard" -> {
                                        acc.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
                                    }
                                    "select_all_replace" -> {
                                        val req = CommandValidator.parseType(stepObj)
                                        executeType(text = req.text, clear = true, submit = req.submit, mode = req.mode, delayMs = req.delayMs, human = req.human)
                                    }
                                    "type_batch" -> {
                                        val items = stepObj["items"] as? JsonArray ?: throw IllegalArgumentException("type_batch requires items array.")
                                        for (item in items) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            executeType(text = item.jsonPrimitive.content, clear = false, submit = false, mode = "auto", delayMs = 0L, human = false)
                                        }
                                    }
                                    "burst_tap" -> {
                                        val bx = CommandValidator.optInt(stepObj, "x", 0, 100_000) ?: 0
                                        val by = CommandValidator.optInt(stepObj, "y", 0, 100_000) ?: 0
                                        val count = CommandValidator.optInt(stepObj, "count", 1, 50) ?: 5
                                        val interval = (CommandValidator.optInt(stepObj, "intervalMs", 0, 10_000) ?: 30).toLong()
                                        repeat(count) { k ->
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            GestureEngine.tap(acc, bx, by, 25L, screen.width, screen.height, false, null)
                                            if (interval > 0L && k + 1 < count) {
                                                if (!SafetyGate.awaitDelayUnlessPaused(interval)) throw PausedByUserException()
                                            }
                                        }
                                    }
                                    "dismiss_if" -> {
                                        val sel = SuperfastSupport.optSelector(stepObj)
                                        if (sel != null) {
                                            val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)
                                            if (r is SelectorResolveResult.Matched) {
                                                GestureEngine.tap(acc, r.center.x, r.center.y, 50L, screen.width, screen.height, false, null)
                                            }
                                        }
                                    }
                                    "scroll_to" -> {
                                        val sel = SuperfastSupport.optSelector(stepObj)
                                            ?: throw IllegalArgumentException("scroll_to requires selector.")
                                        val dir = CommandValidator.optString(stepObj, "direction") ?: "down"
                                        val maxS = CommandValidator.optInt(stepObj, "maxScrolls", 1, 25) ?: 8
                                        var found = false
                                        for (s in 0..maxS) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)
                                            if (r is SelectorResolveResult.Matched) {
                                                found = true
                                                break
                                            }
                                            if (s < maxS) {
                                                GestureEngine.scroll(acc, null, null, dir, 4, null, null, 200L, screen.width, screen.height, false)
                                                SafetyGate.awaitDelayUnlessPaused(120L)
                                            }
                                        }
                                        if (!found) throw TargetNotFoundException("scroll_to could not find selector.")
                                    }
                                    "wait_stable" -> {
                                        val wt = (CommandValidator.optInt(stepObj, "timeoutMs", 50, 30_000) ?: 2500).toLong()
                                        val deadline = SystemClock.elapsedRealtime() + wt
                                        var prevH = ""
                                        while (SystemClock.elapsedRealtime() < deadline) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            val h = SuperfastSupport.computeObservationHash(acc.getCurrentPackage() ?: "", acc.dumpUiTree(false))
                                            if (prevH.isNotEmpty() && h == prevH) break
                                            prevH = h
                                            SafetyGate.awaitDelayUnlessPaused(80L)
                                        }
                                    }
                                    "assert_text", "assert_not_text" -> {
                                        val txt = CommandValidator.requireString(stepObj, "text").lowercase()
                                        val found = acc.dumpUiTree(false).any {
                                            it.text.lowercase().contains(txt) || it.contentDesc.lowercase().contains(txt)
                                        }
                                        if (stepType == "assert_text" && !found) throw TargetNotFoundException("assert_text failed: '$txt'")
                                        if (stepType == "assert_not_text" && found) throw IllegalStateException("assert_not_text failed: '$txt' visible")
                                    }
                                    "assert_pkg" -> {
                                        val want = CommandValidator.requireString(stepObj, "packageName").lowercase()
                                        val cur = (acc.getCurrentPackage() ?: "").lowercase()
                                        if (!cur.contains(want)) throw IllegalStateException("assert_pkg failed: '$cur' != '$want'")
                                    }
                                    "back_until_pkg" -> {
                                        val want = CommandValidator.requireString(stepObj, "packageName").lowercase()
                                        val maxB = CommandValidator.optInt(stepObj, "max", 1, 12) ?: 5
                                        for (k in 0 until maxB) {
                                            if ((acc.getCurrentPackage() ?: "").lowercase().contains(want)) break
                                            acc.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
                                            SafetyGate.awaitDelayUnlessPaused(180L)
                                        }
                                    }
                                    "highlight" -> {
                                        val hx = CommandValidator.optInt(stepObj, "x", 0, 100_000) ?: 0
                                        val hy = CommandValidator.optInt(stepObj, "y", 0, 100_000) ?: 0
                                        val hr = CommandValidator.optInt(stepObj, "radius", 6, 300) ?: 36
                                        val hd = (CommandValidator.optInt(stepObj, "durationMs", 50, 5000) ?: 450).toLong()
                                        acc.showHighlightOverlay(hx, hy, hr, hd, CommandValidator.optString(stepObj, "color") ?: "#22D3EE")
                                    }
                                    "fill_form" -> {
                                        val fields = stepObj["fields"] as? JsonArray ?: throw IllegalArgumentException("fill_form requires fields array.")
                                        for (fEl in fields) {
                                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                                            val fObj = fEl as? JsonObject ?: continue
                                            val sel = SuperfastSupport.optSelector(fObj) ?: continue
                                            val text = fObj["text"]?.jsonPrimitive?.content ?: ""
                                            val clear = fObj["clear"]?.jsonPrimitive?.booleanOrNull ?: false
                                            when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                                                is SelectorResolveResult.Matched -> {
                                                    val confirmed = focusAndWaitEditable(acc, r.center.x, r.center.y, screen)
                                                    executeType(text = text, clear = clear, submit = false, mode = "auto", delayMs = 0L, human = false, targetX = r.center.x, targetY = r.center.y, targetFocusConfirmed = confirmed)
                                                }
                                                is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements.")
                                                is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                                            }
                                        }
                                        if (CommandValidator.optBoolean(stepObj, "submit", false)) {
                                            val subSel = SuperfastSupport.optSelector(
                                                buildJsonObject {
                                                    stepObj["submitSelector"]?.let { put("selector", it) }
                                                },
                                            )
                                            if (subSel != null) {
                                                when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), subSel, lastObservedRefs)) {
                                                    is SelectorResolveResult.Matched -> {
                                                        GestureEngine.tap(acc, r.center.x, r.center.y, 50L, screen.width, screen.height, false, null)
                                                    }
                                                    is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Submit selector matched ${r.candidates.size} elements; pass nth or ref.")
                                                    is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                                                }
                                            } else {
                                                executeKey(CommandValidator.parseKey(buildJsonObject { put("key", "ENTER") }))
                                            }
                                        }
                                    }
                                    else -> throw IllegalArgumentException("Unsupported workflow step type: $stepType")
                                }
                                stepResults.add(
                                    buildJsonObject {
                                        put("index", idx)
                                        put("type", stepType)
                                        put("status", "ok")
                                        put("ms", SystemClock.elapsedRealtime() - t0)
                                        stepAid?.let { put("actionId", it) }
                                    },
                                )
                            } catch (se: Throwable) {
                                if (se is PausedByUserException || se is CancellationException) throw se
                                val stepCode = mapErrorCode(se)
                                stepResults.add(
                                    buildJsonObject {
                                        put("index", idx)
                                        put("type", stepType)
                                        put("status", "error")
                                        put("ms", SystemClock.elapsedRealtime() - t0)
                                        stepAid?.let { put("actionId", it) }
                                        put(
                                            "error",
                                            buildJsonObject {
                                                put("code", stepCode)
                                                put("message", se.message ?: "step failed")
                                            },
                                        )
                                    },
                                )
                                if (stopOnError) {
                                    stoppedAt = idx
                                    break
                                }
                            }
                        }
                        buildJsonObject {
                            put("completed", stoppedAt == null)
                            stoppedAt?.let { put("stoppedAt", it) }
                            put("stepCount", stepResults.size)
                            put("steps", kotlinx.serialization.json.JsonArray(stepResults))
                            if (finalObserve && stoppedAt == null) {
                                val els = acc.dumpUiTree(false)
                                val (cArr, rMap) = SuperfastSupport.buildCompactElementsJson(els, 200)
                                lastObservedRefs = rMap
                                put(
                                    "finalObserve",
                                    buildJsonObject {
                                        put("activePackage", acc.getCurrentPackage() ?: "")
                                        put("elements", cArr)
                                        put("hash", SuperfastSupport.computeObservationHash(acc.getCurrentPackage() ?: "", els))
                                    },
                                )
                            }
                        }
                    } finally {
                        if (keepMin > 0) keepAwake.release()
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
                    val maxWidth = CommandValidator.optInt(params, "maxWidth", 64, 4096)
                    val quality = CommandValidator.optInt(params, "quality", 1, 100)
                    val fmt = CommandValidator.optString(params, "format")
                    val frames = (CommandValidator.optInt(params, "frames", 1, 12) ?: 1)
                    val intervalMs = (CommandValidator.optInt(params, "intervalMs", 50, 5000) ?: 200).toLong()
                    val wantContactSheet = CommandValidator.optBoolean(params, "contactSheet", false)
                    val cropObj = params["crop"] as? JsonObject
                    val cropRect = if (cropObj != null) {
                        val cx = CommandValidator.requireInt(cropObj, "x", 0, 100_000)
                        val cy = CommandValidator.requireInt(cropObj, "y", 0, 100_000)
                        val cw = CommandValidator.requireInt(cropObj, "w", 1, 100_000)
                        val ch = CommandValidator.requireInt(cropObj, "h", 1, 100_000)
                        android.graphics.Rect(cx, cy, cx + cw, cy + ch)
                    } else {
                        null
                    }

                    val captured = ScreenCaptureManager.capturePng(this, req.method, acc)
                    val finalImg: SuperfastSupport.TransformedImage
                    var contactSheetBuilt = false
                    if (frames > 1) {
                        val framePngs = mutableListOf(captured.pngBytes)
                        for (fi in 1 until frames) {
                            delay(intervalMs)
                            val next = runCatching { ScreenCaptureManager.capturePng(this, req.method, acc) }.getOrNull() ?: break
                            framePngs.add(next.pngBytes)
                        }
                        val sheet = if (wantContactSheet) {
                            SuperfastSupport.buildContactSheet(framePngs, fmt ?: "jpeg", quality ?: 78)
                        } else {
                            null
                        }
                        if (sheet != null) {
                            finalImg = sheet
                            contactSheetBuilt = true
                        } else {
                            finalImg = SuperfastSupport.transformScreenshot(captured.pngBytes, maxWidth, quality, fmt, cropRect)
                        }
                    } else {
                        finalImg = SuperfastSupport.transformScreenshot(captured.pngBytes, maxWidth, quality, fmt, cropRect)
                    }

                    val elements = if (req.includeUi && acc != null) {
                        acc.dumpUiTree(SafetyGate.includeNonInteractiveNodes.value)
                    } else {
                        emptyList()
                    }
                    val sha256 = HmacAuth.sha256Hex(finalImg.bytes)
                    val totalChunks = wsClient.sendBinaryPayload(
                        id = id,
                        kind = "screenshot",
                        mime = finalImg.mime,
                        bytes = finalImg.bytes,
                        sha256 = sha256,
                    )
                    buildJsonObject {
                        put("timestamp", Instant.now().toString())
                        put("screen", ProtocolJson.json.encodeToJsonElement(captured.screen))
                        put("activePackage", acc?.getCurrentPackage() ?: "")
                        put("captureMethod", captured.method)
                        put("screenOn", keepAwake.isScreenOn())
                        put("keyguardLocked", keepAwake.isKeyguardLocked())
                        put("keepAwake", keepAwake.status())
                        if (contactSheetBuilt) put("contactSheet", true)
                        finalImg.transform?.let { put("captureTransform", it) }
                        put("elementCount", elements.size)
                        put("elements", ProtocolJson.json.encodeToJsonElement(elements))
                        put("hasBinary", true)
                        put("totalChunks", totalChunks)
                        put("sha256", sha256)
                    }
                }

                "tap", "long_press" -> {
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val sel = SuperfastSupport.optSelector(params)
                    var matchedLabel: String? = null
                    val x: Int
                    val y: Int
                    val dMs: Long
                    val h: Boolean
                    val j: Int?
                    if (sel != null) {
                        val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)
                        when (r) {
                            is SelectorResolveResult.Matched -> {
                                x = r.center.x
                                y = r.center.y
                                matchedLabel = r.label.ifBlank { r.ref }
                            }
                            is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                            is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                        }
                        dMs = (CommandValidator.optInt(params, "durationMs", 1, 60_000) ?: if (command == "long_press") 600 else 50).toLong()
                        h = CommandValidator.optBoolean(params, "human", false)
                        j = CommandValidator.optInt(params, "jitter", 0, 200)
                    } else {
                        val req = CommandValidator.parseTap(params, isLongPress = command == "long_press")
                        x = req.x
                        y = req.y
                        dMs = req.durationMs
                        h = req.human
                        j = req.jitter
                    }
                    val ok = GestureEngine.tap(acc, x, y, dMs, screen.width, screen.height, h, j)
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("dispatched", ok)
                        put("x", x)
                        put("y", y)
                        matchedLabel?.let { put("matched", it) }
                        obs?.let { put("observation", it) }
                    }
                }

                "click" -> {
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val sel = SuperfastSupport.optSelector(params)
                    var matchedLabel: String? = null
                    val x: Int
                    val y: Int
                    val button: String
                    val clicks: Int
                    val durationMs: Long
                    val human: Boolean
                    val jitter: Int?
                    if (sel != null) {
                        val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)
                        when (r) {
                            is SelectorResolveResult.Matched -> {
                                x = r.center.x
                                y = r.center.y
                                matchedLabel = r.label.ifBlank { r.ref }
                            }
                            is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                            is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                        }
                        button = (CommandValidator.optString(params, "button") ?: "left").lowercase()
                        clicks = CommandValidator.optInt(params, "clicks", 1, 5) ?: 1
                        durationMs = (CommandValidator.optInt(params, "durationMs", 1, 60_000) ?: 50).toLong()
                        human = CommandValidator.optBoolean(params, "human", false)
                        jitter = CommandValidator.optInt(params, "jitter", 0, 200)
                    } else {
                        val req = CommandValidator.parseClick(params)
                        x = req.x
                        y = req.y
                        button = req.button
                        clicks = req.clicks
                        durationMs = req.durationMs
                        human = req.human
                        jitter = req.jitter
                    }
                    val ok = GestureEngine.click(
                        service = acc,
                        x = x,
                        y = y,
                        button = button,
                        clicks = clicks,
                        durationMs = durationMs,
                        screenWidth = screen.width,
                        screenHeight = screen.height,
                        human = human,
                        jitter = jitter,
                    )
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("dispatched", ok)
                        put("x", x)
                        put("y", y)
                        put("button", button)
                        put("clicks", clicks)
                        matchedLabel?.let { put("matched", it) }
                        obs?.let { put("observation", it) }
                    }
                }

                "move" -> {
                    val req = CommandValidator.parseMove(params)
                    val acc = requireAccessibility()
                    val (ok, tx, ty) = executeMove(acc, req.x, req.y, req.waypoints)
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("dispatched", ok)
                        put("x", tx)
                        put("y", ty)
                        obs?.let { put("observation", it) }
                    }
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
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("dispatched", ok)
                        obs?.let { put("observation", it) }
                    }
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
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("dispatched", ok)
                        obs?.let { put("observation", it) }
                    }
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

                "draw" -> {
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val strokes = SuperfastSupport.parseDrawStrokes(params)
                    val batchSize = CommandValidator.optInt(params, "batchSize", 1, 10) ?: 8
                    val gapMs = (CommandValidator.optInt(params, "gapMs", 0, 500) ?: 12).toLong()
                    val startMs = SystemClock.elapsedRealtime()
                    var dispatched = 0
                    for (chunkStart in strokes.indices step batchSize) {
                        if (SafetyGate.isPaused.value) throw PausedByUserException()
                        val chunkEnd = (chunkStart + batchSize).coerceAtMost(strokes.size)
                        for (s in strokes.subList(chunkStart, chunkEnd)) {
                            if (SafetyGate.isPaused.value) throw PausedByUserException()
                            if (GestureEngine.customGesture(acc, listOf(s), screen.width, screen.height)) {
                                dispatched++
                            }
                        }
                        if (gapMs > 0L && chunkEnd < strokes.size) {
                            if (!SafetyGate.awaitDelayUnlessPaused(gapMs)) throw PausedByUserException()
                        }
                    }
                    buildJsonObject {
                        put("dispatched", dispatched)
                        put("strokeCount", strokes.size)
                        put("elapsedMs", SystemClock.elapsedRealtime() - startMs)
                    }
                }

                "region_hash" -> {
                    val acc = requireAccessibility()
                    val rx = CommandValidator.optInt(params, "x", 0, 100_000) ?: 0
                    val ry = CommandValidator.optInt(params, "y", 0, 100_000) ?: 0
                    val rw = CommandValidator.optInt(params, "w", 1, 100_000) ?: 200
                    val rh = CommandValidator.optInt(params, "h", 1, 100_000) ?: 200
                    val prevHash = CommandValidator.optString(params, "prevHash")
                    val cap = ScreenCaptureManager.capturePng(this, "auto", acc)
                    SuperfastSupport.computeRegionHash(cap.pngBytes, rx, ry, rw, rh, prevHash)
                }

                "highlight" -> {
                    val acc = requireAccessibility()
                    val hx = CommandValidator.optInt(params, "x", 0, 100_000) ?: 0
                    val hy = CommandValidator.optInt(params, "y", 0, 100_000) ?: 0
                    val hr = CommandValidator.optInt(params, "radius", 6, 300) ?: 36
                    val hd = (CommandValidator.optInt(params, "durationMs", 50, 5000) ?: 450).toLong()
                    val color = CommandValidator.optString(params, "color") ?: "#22D3EE"
                    val ok = acc.showHighlightOverlay(hx, hy, hr, hd, color)
                    buildJsonObject {
                        put("highlighted", ok)
                        put("x", hx)
                        put("y", hy)
                        put("durationMs", hd)
                    }
                }

                "fill_form" -> {
                    val acc = requireAccessibility()
                    val screen = ScreenCaptureManager.getScreenInfo(this)
                    val fields = params["fields"] as? JsonArray
                        ?: throw IllegalArgumentException("fill_form requires non-empty 'fields' array.")
                    var filled = 0
                    for (fEl in fields) {
                        if (SafetyGate.isPaused.value) throw PausedByUserException()
                        val fObj = fEl as? JsonObject ?: continue
                        val sel = SuperfastSupport.optSelector(fObj)
                            ?: throw IllegalArgumentException("fill_form field missing selector.")
                        val text = fObj["text"]?.jsonPrimitive?.content ?: ""
                        val clear = fObj["clear"]?.jsonPrimitive?.booleanOrNull ?: false
                        when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                            is SelectorResolveResult.Matched -> {
                                val confirmed = focusAndWaitEditable(acc, r.center.x, r.center.y, screen)
                                executeType(
                                    text = text,
                                    clear = clear,
                                    submit = false,
                                    mode = "auto",
                                    delayMs = 0L,
                                    human = false,
                                    targetX = r.center.x,
                                    targetY = r.center.y,
                                    targetFocusConfirmed = confirmed,
                                )
                                filled++
                            }
                            is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                            is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                        }
                    }
                    val submit = CommandValidator.optBoolean(params, "submit", false)
                    var submitted = false
                    if (submit) {
                        val subSel = SuperfastSupport.optSelector(
                            buildJsonObject {
                                params["submitSelector"]?.let { put("selector", it) }
                            },
                        )
                        if (subSel != null) {
                            when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), subSel, lastObservedRefs)) {
                                is SelectorResolveResult.Matched -> {
                                    submitted = GestureEngine.tap(acc, r.center.x, r.center.y, 50L, screen.width, screen.height, false, null)
                                }
                                is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Submit selector matched ${r.candidates.size} elements; pass nth or ref.")
                                is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                            }
                        } else {
                            executeKey(CommandValidator.parseKey(buildJsonObject { put("key", "ENTER") }))
                            submitted = true
                        }
                    }
                    buildJsonObject {
                        put("filled", filled)
                        put("submitted", submitted)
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
                    val sel = SuperfastSupport.optSelector(params)
                    var targetX: Int? = null
                    var targetY: Int? = null
                    var targetFocusConfirmed = true
                    var matchedLabel: String? = null
                    if (sel != null) {
                        val acc = requireAccessibility()
                        val screen = ScreenCaptureManager.getScreenInfo(this)
                        when (val r = SuperfastSupport.resolveSelectorOnTree(acc.getRootNode(), sel, lastObservedRefs)) {
                            is SelectorResolveResult.Matched -> {
                                targetX = r.center.x
                                targetY = r.center.y
                                matchedLabel = r.label.ifBlank { r.ref }
                                targetFocusConfirmed = focusAndWaitEditable(acc, r.center.x, r.center.y, screen)
                            }
                            is SelectorResolveResult.Ambiguous -> throw AmbiguousTargetException("Selector matched ${r.candidates.size} elements; pass nth or ref.")
                            is SelectorResolveResult.NotFound -> throw TargetNotFoundException(r.reason)
                        }
                    }
                    val req = CommandValidator.parseType(params)
                    val (ok, method) = executeType(
                        text = req.text,
                        clear = req.clear,
                        submit = req.submit,
                        mode = req.mode,
                        delayMs = req.delayMs,
                        human = req.human,
                        targetX = targetX,
                        targetY = targetY,
                        targetFocusConfirmed = targetFocusConfirmed,
                    )
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("typed", ok)
                        put("length", req.text.length)
                        put("mode", req.mode)
                        put("method", method)
                        matchedLabel?.let { put("matched", it) }
                        if (targetX != null && targetY != null) {
                            put("focusVerified", targetFocusConfirmed)
                        }
                        obs?.let { put("observation", it) }
                    }
                }

                "key" -> {
                    val req = CommandValidator.parseKey(params)
                    val ok = executeKey(req)
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("performed", ok)
                        put("key", req.canonical)
                        put("action", req.action)
                        put("repeat", req.repeat)
                        obs?.let { put("observation", it) }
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
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("launched", req.component ?: req.packageName ?: "")
                        obs?.let { put("observation", it) }
                    }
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
                    val obs = maybeBuildObservationJson(params)
                    buildJsonObject {
                        put("opened", url)
                        obs?.let { put("observation", it) }
                    }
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
            if (actionId != null && command != "action_status") {
                actionIdCache.put(CachedActionRecord(actionId = actionId, status = "executed", data = data))
            }
            wsClient.sendCommandResponse(id = id, ok = true, data = data)
        } catch (t: Throwable) {
            if (t is CancellationException) throw t
            val code = mapErrorCode(t)
            val errMsg = t.message ?: "Command failed"
            if (actionId != null && command != "action_status" && code != ErrorCodes.ERR_PAUSED_BY_USER && code != ErrorCodes.ERR_TIMEOUT) {
                actionIdCache.put(
                    CachedActionRecord(
                        actionId = actionId,
                        status = "failed",
                        errorCode = code,
                        errorMessage = errMsg,
                    ),
                )
            }
            SafetyGate.recordLog("$command ($code)", false)
            wsClient.sendCommandResponse(
                id = id,
                ok = false,
                error = CmdErrorDto(code, errMsg),
            )
        }
    }

    private suspend fun focusAndWaitEditable(
        acc: PilotAccessibilityService,
        centerX: Int,
        centerY: Int,
        screen: ScreenInfo,
    ): Boolean {
        GestureEngine.tap(acc, centerX, centerY, 50L, screen.width, screen.height, false, null)
        val isWebView = withContext(Dispatchers.Main) { acc.isWebViewContext() }
        val minSettleMs = if (isWebView) 250L else 100L
        val maxWaitMs = 550L
        val pollMs = 50L
        var triedDirectFocus = false
        val startMs = SystemClock.elapsedRealtime()
        while (true) {
            val elapsed = SystemClock.elapsedRealtime() - startMs
            val remaining = maxWaitMs - elapsed
            if (remaining <= 0L) break
            val stepWait = pollMs.coerceAtMost(remaining)
            if (!SafetyGate.awaitDelayUnlessPaused(stepWait)) throw PausedByUserException()
            val afterWaitElapsed = SystemClock.elapsedRealtime() - startMs
            if (afterWaitElapsed >= minSettleMs) {
                val targetFocused = withContext(Dispatchers.Main) {
                    acc.hasFocusedEditableAt(centerX, centerY)
                }
                if (targetFocused) return true
                if (!triedDirectFocus && afterWaitElapsed >= (if (isWebView) 300L else 200L)) {
                    triedDirectFocus = true
                    withContext(Dispatchers.Main) {
                        acc.focusEditableAt(centerX, centerY)
                    }
                }
            }
        }
        return withContext(Dispatchers.Main) {
            acc.hasFocusedEditableAt(centerX, centerY)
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
        targetX: Int? = null,
        targetY: Int? = null,
        targetFocusConfirmed: Boolean = true,
    ): Pair<Boolean, String> {
        val ime = OmniPilotImeService.instance
        val acc = PilotAccessibilityService.instance
        val hasTargetPoint = targetX != null && targetY != null

        // Only commit via IME when target focus is verified (or no selector target was given).
        // Otherwise commitText() would leak into the previously focused field (e.g. Title).
        if (ime != null && (!hasTargetPoint || targetFocusConfirmed)) {
            var hasIc = ime.hasInputConnection()
            if (!hasIc && acc != null && !hasTargetPoint) {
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
            val accOk = acc.typeText(
                text = text,
                clear = clear,
                submit = submit,
                mode = mode,
                delayMs = delayMs,
                human = human,
                targetX = targetX,
                targetY = targetY,
            )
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

    private fun mapErrorCode(t: Throwable): String = when (t) {
        is PausedByUserException -> ErrorCodes.ERR_PAUSED_BY_USER
        is AmbiguousTargetException -> ErrorCodes.ERR_AMBIGUOUS_TARGET
        is TargetNotFoundException -> ErrorCodes.ERR_TARGET_NOT_FOUND
        is TimeoutStepException -> ErrorCodes.ERR_TIMEOUT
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

    private suspend fun maybeBuildObservationJson(params: JsonObject): JsonObject? {
        val want = CommandValidator.optBoolean(params, "returnObserve", false) ||
            CommandValidator.optBoolean(params, "observeDiff", false)
        if (!want) return null
        val acc = PilotAccessibilityService.instance ?: return null
        val settleMs = CommandValidator.optInt(params, "settleMs", 0, 5000) ?: 0
        if (settleMs > 0 && !SafetyGate.awaitDelayUnlessPaused(settleMs.toLong())) {
            throw PausedByUserException()
        }
        val els = acc.dumpUiTree(false)
        val activePkg = acc.getCurrentPackage() ?: ""
        val (cArr, rMap) = SuperfastSupport.buildCompactElementsJson(els, 200)
        lastObservedRefs = rMap
        return buildJsonObject {
            put("activePackage", activePkg)
            put("elementCount", cArr.size)
            put("elements", cArr)
            put("hash", SuperfastSupport.computeObservationHash(activePkg, els))
        }
    }

    private class AccessibilityDisabledException : IllegalStateException("AccessibilityService is not enabled.")
    private class UserDeniedException(message: String) : SecurityException(message)
    private class AmbiguousTargetException(message: String) : IllegalStateException(message)
    private class TargetNotFoundException(message: String) : IllegalStateException(message)
    private class TimeoutStepException(message: String) : IllegalStateException(message)
}
