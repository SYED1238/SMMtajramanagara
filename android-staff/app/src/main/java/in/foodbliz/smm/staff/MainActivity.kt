package `in`.foodbliz.smm.staff

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.google.android.material.button.MaterialButton
import org.json.JSONObject
import java.lang.ref.WeakReference

/**
 * Play-Store-compliant API 36 Activity hosting `/waiter` or `/kitchen-in` inside a hardened WebView
 * with Edge-to-Edge insets, Predictive Back (`OnBackPressedDispatcher`), offline hotspot recovery,
 * runtime `POST_NOTIFICATIONS` UX, and `window.SMMNative` bridge.
 */
class MainActivity : AppCompatActivity() {

    companion object {
        @Volatile
        private var activeRef: WeakReference<MainActivity>? = null

        @Volatile
        private var appCtxRef: Context? = null

        fun getAppContextOrNull(): Context? = appCtxRef

        fun isTrustedPortalHost(host: String?): Boolean {
            if (host.isNullOrBlank()) return false
            val h = host.trim().lowercase()
            return h == "smmtaj-ramanagara.foodbliz.in" ||
                h.endsWith(".smmtaj-ramanagara.foodbliz.in") ||
                h == "smmtajimperia.foodbliz.in" ||
                h.endsWith(".smmtajimperia.foodbliz.in") ||
                h == "smmtaj-ramanagara.pages.dev" ||
                h.endsWith(".smmtaj-ramanagara.pages.dev") ||
                h == "foodbliz.in" ||
                h.endsWith(".foodbliz.in")
        }

        fun isTrustedPortalUrl(rawUrl: String?): Boolean {
            val clean = rawUrl?.trim().orEmpty()
            if (clean.isEmpty()) return false
            return try {
                val uri = Uri.parse(clean)
                val scheme = uri.scheme?.lowercase().orEmpty()
                val host = uri.host?.lowercase().orEmpty()
                if (host.isEmpty()) return false
                when {
                    scheme == "https" -> isTrustedPortalHost(host)
                    BuildConfig.DEBUG && scheme == "http" ->
                        host == "localhost" || host == "127.0.0.1" || host == "10.0.2.2"
                    else -> false
                }
            } catch (_: Exception) {
                false
            }
        }

        fun sanitizeTrustedBaseUrl(rawUrl: String?): String {
            val clean = rawUrl?.trim()?.trimEnd('/').orEmpty()
            if (!isTrustedPortalUrl(clean)) return BuildConfig.DEFAULT_BASE_URL
            return try {
                val uri = Uri.parse(clean)
                val scheme = uri.scheme?.lowercase().orEmpty()
                val authority = uri.encodedAuthority.orEmpty()
                if (scheme.isNotEmpty() && authority.isNotEmpty()) "$scheme://$authority" else BuildConfig.DEFAULT_BASE_URL
            } catch (_: Exception) {
                BuildConfig.DEFAULT_BASE_URL
            }
        }

        fun notifyWebViewAlarmStopped(alertId: String) {
            val act = activeRef?.get() ?: return
            act.runOnUiThread {
                val quoted = JSONObject.quote(alertId)
                act.webView?.evaluateJavascript(
                    "if (typeof window.smmOnNativeAlarmStopped === 'function') window.smmOnNativeAlarmStopped($quoted);",
                    null
                )
            }
        }
    }

    private lateinit var rootContainer: FrameLayout
    private lateinit var swipeRefresh: SwipeRefreshLayout
    private var webView: WebView? = null
    private lateinit var progressBar: ProgressBar
    private lateinit var notifPermissionBanner: LinearLayout
    private lateinit var btnEnableAlerts: MaterialButton
    private lateinit var btnDismissPermBanner: ImageButton
    private lateinit var offlineOverlay: FrameLayout
    private lateinit var offlineCard: LinearLayout
    private lateinit var tvOfflineTitle: TextView
    private lateinit var tvOfflineDetail: TextView
    private lateinit var btnRetryConnection: MaterialButton

    private val mainHandler = Handler(Looper.getMainLooper())
    private var connectivityManager: ConnectivityManager? = null
    private var isNetworkCallbackRegistered = false
    private var mainFrameLoadFailed = false
    private var permBannerDismissedThisSession = false
    private var renderCrashCount = 0
    private var lastBackPressedElapsedMs = 0L

    @Volatile
    private var lastKnownUrl: String = ""

    private val requestNotificationPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            hidePermissionBanner()
        } else {
            permBannerDismissedThisSession = false
            updatePermissionBannerVisibility()
        }
        webView?.evaluateJavascript(
            "if (typeof window.smmOnNativeNotificationPermissionChanged === 'function') window.smmOnNativeNotificationPermissionChanged($granted);",
            null
        )
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            mainHandler.post {
                if (!isFinishing && !isDestroyed && mainFrameLoadFailed) {
                    retryLoadPortal()
                }
            }
        }
    }

    fun getCurrentPortalUrl(): String? = lastKnownUrl.ifBlank { null }

    fun requestNotificationPermissionFromBridge() {
        runOnUiThread {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    requestNotificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    return@runOnUiThread
                }
            }
            if (!NotificationHelper.canPostNotifications(this)) {
                openAppNotificationSettings()
            }
        }
    }

    fun openAppNotificationSettings() {
        runOnUiThread {
            try {
                val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                    }
                } else {
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.parse("package:$packageName")
                    }
                }
                startActivity(intent)
            } catch (_: Exception) {
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        )
        super.onCreate(savedInstanceState)

        appCtxRef = applicationContext
        activeRef = WeakReference(this)
        StaffMonitorState.ensureLoaded(this)
        NotificationHelper.ensureChannels(this)

        if (BuildConfig.KEEP_SCREEN_ON_ALWAYS) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }

        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.rootContainer)
        swipeRefresh = findViewById(R.id.swipeRefresh)
        webView = findViewById(R.id.webView)
        progressBar = findViewById(R.id.progressBar)
        notifPermissionBanner = findViewById(R.id.notifPermissionBanner)
        btnEnableAlerts = findViewById(R.id.btnEnableAlerts)
        btnDismissPermBanner = findViewById(R.id.btnDismissPermBanner)
        offlineOverlay = findViewById(R.id.offlineOverlay)
        offlineCard = findViewById(R.id.offlineCard)
        tvOfflineTitle = findViewById(R.id.tvOfflineTitle)
        tvOfflineDetail = findViewById(R.id.tvOfflineDetail)
        btnRetryConnection = findViewById(R.id.btnRetryConnection)

        applyEdgeToEdgeInsets()
        constrainOfflineCardWidth()
        setupPermissionBanner()
        setupOfflineOverlay()
        setupBackNavigation()
        configureWebView(webView!!)
        setupSwipeRefresh()
        registerNetworkObserver()

        val initialUrl = resolveLaunchUrl(intent)
        lastKnownUrl = initialUrl

        if (savedInstanceState == null) {
            webView?.loadUrl(initialUrl)
        } else {
            webView?.restoreState(savedInstanceState)
        }

        handleAlarmStopIntentIfPresent(intent)
        requestNotificationPermissionOnFirstLaunch()

        if (StaffMonitorState.isShiftActive(this) && StaffMonitorState.getStaffToken(this).isNotBlank()) {
            OrderMonitorService.startForShift(this)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAlarmStopIntentIfPresent(intent)
        val deepUrl = intent.dataString
        if (!deepUrl.isNullOrBlank() && isTrustedPortalUrl(deepUrl)) {
            lastKnownUrl = deepUrl
            webView?.loadUrl(deepUrl)
        }
    }

    override fun onResume() {
        super.onResume()
        activeRef = WeakReference(this)
        StaffMonitorState.isAppInForeground = true
        updatePermissionBannerVisibility()
        if (StaffMonitorState.isShiftActive(this)) {
            NotificationHelper.updateOngoingStatus(
                this,
                StaffMonitorState.getSavedStatusCount(this),
                StaffMonitorState.getSavedStatusText(this)
            )
        }
    }

    override fun onPause() {
        StaffMonitorState.isAppInForeground = false
        try {
            CookieManager.getInstance().flush()
        } catch (_: Exception) {
        }
        if (StaffMonitorState.isShiftActive(this)) {
            NotificationHelper.updateOngoingStatus(
                this,
                StaffMonitorState.getSavedStatusCount(this),
                StaffMonitorState.getSavedStatusText(this)
            )
        }
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView?.saveState(outState)
    }

    override fun onDestroy() {
        unregisterNetworkObserver()
        mainHandler.removeCallbacksAndMessages(null)
        if (activeRef?.get() === this) {
            activeRef = null
        }
        super.onDestroy()
    }

    private fun applyEdgeToEdgeInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            windowInsets
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun constrainOfflineCardWidth() {
        val maxPx = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            380f,
            resources.displayMetrics
        ).toInt()
        val widthPx = resources.displayMetrics.widthPixels - TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            48f,
            resources.displayMetrics
        ).toInt()
        val lp = offlineCard.layoutParams
        lp.width = if (widthPx > maxPx) maxPx else ViewGroup.LayoutParams.MATCH_PARENT
        offlineCard.layoutParams = lp
    }

    private fun setupPermissionBanner() {
        btnEnableAlerts.setOnClickListener {
            openAppNotificationSettings()
        }
        btnDismissPermBanner.setOnClickListener {
            permBannerDismissedThisSession = true
            hidePermissionBanner()
        }
    }

    private fun setupOfflineOverlay() {
        btnRetryConnection.setOnClickListener {
            retryLoadPortal()
        }
    }

    private fun setupSwipeRefresh() {
        swipeRefresh.setColorSchemeColors(
            ContextCompat.getColor(this, R.color.smm_olive_gold),
            ContextCompat.getColor(this, R.color.smm_gold_trim)
        )
        swipeRefresh.setOnRefreshListener {
            if (mainFrameLoadFailed) {
                retryLoadPortal()
            } else {
                webView?.reload()
            }
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webView
                if (wv != null && wv.canGoBack()) {
                    wv.goBack()
                    return
                }
                val now = SystemClock.elapsedRealtime()
                if (now - lastBackPressedElapsedMs < 2000L) {
                    isEnabled = false
                    finish()
                } else {
                    lastBackPressedElapsedMs = now
                    Toast.makeText(
                        this@MainActivity,
                        "Press back again to exit",
                        Toast.LENGTH_SHORT
                    ).show()
                }
            }
        })
    }

    private fun requestNotificationPermissionOnFirstLaunch() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            requestNotificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun updatePermissionBannerVisibility() {
        if (NotificationHelper.canPostNotifications(this)) {
            hidePermissionBanner()
        } else if (!permBannerDismissedThisSession) {
            notifPermissionBanner.visibility = View.VISIBLE
        }
    }

    private fun hidePermissionBanner() {
        notifPermissionBanner.visibility = View.GONE
    }

    private fun resolveLaunchUrl(launchIntent: Intent?): String {
        val deepLink = launchIntent?.dataString?.trim()
        if (!deepLink.isNullOrEmpty() && isTrustedPortalUrl(deepLink)) {
            return deepLink
        }
        val base = sanitizeTrustedBaseUrl(StaffMonitorState.getBaseUrl(this))
        return "$base${BuildConfig.PORTAL_PATH}"
    }

    private fun handleAlarmStopIntentIfPresent(intent: Intent?) {
        val act = intent?.action ?: return
        if (act == AlarmActionReceiver.ACTION_STOP_ALARM) {
            val alertId = intent.getStringExtra("alert_id").orEmpty().trim()
            val notifId = intent.getIntExtra("notif_id", -1)
            AlarmAudioManager.stopAlarm(this)
            val silenced = StaffMonitorState.silenceRinging(this, alertId)
            if (alertId.isNotEmpty()) {
                NotificationHelper.cancelUrgentNotification(this, alertId)
            }
            for (id in silenced) {
                NotificationHelper.cancelUrgentNotification(this, id)
            }
            if (notifId != -1) {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(notifId)
            }
            notifyWebViewAlarmStopped(alertId)
            intent.action = null
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = false
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString SMMTajStaffNative/1.0 role/${BuildConfig.APP_ROLE}"
        }

        wv.addJavascriptInterface(WebAppInterface(this), "SMMNative")

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrBlank()) {
                    lastKnownUrl = url
                }
                mainFrameLoadFailed = false
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase().orEmpty()
                val host = uri.host?.lowercase().orEmpty()

                if (scheme == "tel") {
                    return openExternalIntent(Intent(Intent.ACTION_DIAL, uri))
                }

                if (scheme == "mailto" || scheme == "sms" || scheme == "geo" ||
                    scheme == "whatsapp" ||
                    (scheme == "https" && (host == "wa.me" || host == "api.whatsapp.com"))
                ) {
                    return openExternalIntent(Intent(Intent.ACTION_VIEW, uri))
                }

                if (isTrustedPortalUrl(uri.toString())) {
                    return false
                }

                // Block file://, intent://, content://, javascript:, or untrusted origins
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (!url.isNullOrBlank()) {
                    lastKnownUrl = url
                }
                progressBar.visibility = View.GONE
                swipeRefresh.isRefreshing = false
                if (!mainFrameLoadFailed) {
                    renderCrashCount = 0
                    hideOfflineOverlay()
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame != true) return
                val detail = error?.description?.toString()?.takeIf { it.isNotBlank() }
                    ?: "Check your Wi-Fi or mobile hotspot connection and tap Retry."
                showOfflineOverlay(
                    title = "No Internet — Switch to Wi-Fi or Mobile Hotspot",
                    detail = detail
                )
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame != true || errorResponse == null) return
                val status = errorResponse.statusCode
                if (status >= 500) {
                    showOfflineOverlay(
                        title = "Portal Temporarily Unavailable (HTTP $status)",
                        detail = "Switch to stable Wi-Fi or Mobile Hotspot and tap Retry."
                    )
                }
            }

            override fun onReceivedSslError(
                view: WebView?,
                handler: SslErrorHandler?,
                error: SslError?
            ) {
                handler?.cancel()
                val sslHost = try {
                    error?.url?.let { Uri.parse(it).host }
                } catch (_: Exception) {
                    null
                }
                if (sslHost == null || isTrustedPortalHost(sslHost)) {
                    showOfflineOverlay(
                        title = "Secure Connection Error",
                        detail = "HTTPS certificate verification failed. Check device date/time and Wi-Fi, then tap Retry."
                    )
                }
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                renderCrashCount++
                val autoRecover = renderCrashCount <= 1
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val targetUrl = lastKnownUrl.ifBlank { resolveLaunchUrl(null) }
                    if (autoRecover) {
                        rebuildWebViewAndLoad(targetUrl)
                    } else {
                        showOfflineOverlay(
                            title = "Display Needs Reload",
                            detail = "Tap Retry to reconnect to SMM ${if (BuildConfig.APP_ROLE == "kitchen-in") "Kitchen-In" else "Waiter"}."
                        )
                    }
                }
                return true
            }
        }
    }

    private fun openExternalIntent(intent: Intent): Boolean {
        return try {
            startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun showOfflineOverlay(title: String, detail: String) {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            mainFrameLoadFailed = true
            progressBar.visibility = View.GONE
            swipeRefresh.isRefreshing = false
            tvOfflineTitle.text = title
            tvOfflineDetail.text = detail
            offlineOverlay.visibility = View.VISIBLE
            offlineOverlay.bringToFront()
        }
    }

    private fun hideOfflineOverlay() {
        runOnUiThread {
            offlineOverlay.visibility = View.GONE
        }
    }

    private fun retryLoadPortal() {
        hideOfflineOverlay()
        mainFrameLoadFailed = false
        progressBar.visibility = View.VISIBLE
        val target = lastKnownUrl.takeIf { isTrustedPortalUrl(it) }
            ?: resolveLaunchUrl(null)
        val wv = webView
        if (wv == null) {
            rebuildWebViewAndLoad(target)
        } else {
            wv.loadUrl(target)
        }
    }

    private fun rebuildWebViewAndLoad(urlToLoad: String) {
        webView?.let { oldWv ->
            try {
                swipeRefresh.removeView(oldWv)
                oldWv.destroy()
            } catch (_: Exception) {
            }
            webView = null
        }
        val fresh = WebView(this).apply {
            id = R.id.webView
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        swipeRefresh.addView(fresh, 0)
        webView = fresh
        configureWebView(fresh)
        lastKnownUrl = urlToLoad
        fresh.loadUrl(urlToLoad)
    }

    private fun registerNetworkObserver() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            connectivityManager = cm
            cm.registerDefaultNetworkCallback(networkCallback)
            isNetworkCallbackRegistered = true
        } catch (_: Exception) {
        }
    }

    private fun unregisterNetworkObserver() {
        if (!isNetworkCallbackRegistered) return
        try {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        } catch (_: Exception) {
        }
        isNetworkCallbackRegistered = false
    }
}
