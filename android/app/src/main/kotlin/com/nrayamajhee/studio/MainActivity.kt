package com.nrayamajhee.studio

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.View
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * The Device, in a WebView over the whole window. It loads web-rust's build
 * from the APK at https://appassets.androidplatform.net, a secure origin, as
 * AudioWorklet needs, or a `trunk serve` when built with -PstudioUrl.
 */
class MainActivity : ComponentActivity() {
  private lateinit var frame: FrameLayout
  private lateinit var web: WebView

  private val start = BuildConfig.STUDIO_URL.ifEmpty { "https://${WebViewAssetLoader.DEFAULT_DOMAIN}/" }.toUri()
  private val origin = start.origin()

  private val back = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() = web.goBack()
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

    val loader = WebViewAssetLoader.Builder().addPathHandler("/", DistHandler(assets)).build()
    web = WebView(this).apply {
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.mediaPlaybackRequiresUserGesture = false
      // The Device has a fixed native size; the system font scale would break it.
      settings.textZoom = 100
      settings.allowFileAccess = false
      settings.allowContentAccess = false
      overScrollMode = View.OVER_SCROLL_NEVER
      setBackgroundColor(Color.TRANSPARENT)
      webViewClient = Client(loader)
      webChromeClient = Chrome()
    }
    frame = FrameLayout(this).apply { addView(web) }
    setContentView(frame)

    ViewCompat.setOnApplyWindowInsetsListener(frame) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }

    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
      WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    ) {
      WebViewCompat.addWebMessageListener(web, "studioAndroid", setOf(origin)) { _, message, _, _, _ ->
        message.data?.let(::onMessage)
      }
      val bridge = resources.openRawResource(R.raw.bridge).bufferedReader().use { it.readText() }
      WebViewCompat.addDocumentStartJavaScript(web, bridge, setOf(origin))
    }

    onBackPressedDispatcher.addCallback(this, back)
    web.loadUrl(start.toString())
  }

  override fun onResume() {
    super.onResume()
    web.onResume()
  }

  override fun onPause() {
    web.onPause()
    super.onPause()
  }

  override fun onDestroy() {
    web.destroy()
    super.onDestroy()
  }

  private fun onMessage(data: String) {
    val message = JSONObject(data)
    when (message.optString("type")) {
      "theme" -> theme(message.optBoolean("dark"))
      "save" -> save(message.getString("name"), message.optString("mime"), message.getString("data"))
    }
  }

  private fun theme(dark: Boolean) {
    frame.setBackgroundColor(getColor(if (dark) R.color.surface_dark else R.color.surface))
    WindowCompat.getInsetsController(window, frame).apply {
      isAppearanceLightStatusBars = !dark
      isAppearanceLightNavigationBars = !dark
    }
  }

  private fun save(name: String, mime: String, data: String) {
    thread {
      val saved = saveToDownloads(this, name, mime, Base64.decode(data, Base64.DEFAULT))
      runOnUiThread {
        Toast.makeText(this, getString(if (saved) R.string.saved else R.string.save_failed, name), Toast.LENGTH_SHORT).show()
      }
    }
  }

  private inner class Client(private val loader: WebViewAssetLoader) : WebViewClient() {
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) =
      loader.shouldInterceptRequest(request.url)

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      if (!request.isForMainFrame || request.url.origin() == origin) return false
      try {
        startActivity(Intent(Intent.ACTION_VIEW, request.url))
      } catch (_: ActivityNotFoundException) {
      }
      return true
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
      back.isEnabled = view.canGoBack()
    }

    // A renderer killed for memory would otherwise take the app with it.
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      recreate()
      return true
    }
  }

  private inner class Chrome : WebChromeClient() {
    override fun onPermissionRequest(request: PermissionRequest) {
      if (request.origin.origin() == origin && PermissionRequest.RESOURCE_MIDI_SYSEX in request.resources) {
        request.grant(arrayOf(PermissionRequest.RESOURCE_MIDI_SYSEX))
      } else {
        request.deny()
      }
    }
  }
}

private fun Uri.origin() = "$scheme://$authority"
