package app.chessleaf.reader

import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat

/** Android 17 keeps apps off the local network until the user allows it; sync needs it. */
private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class MainActivity : TauriActivity() {
  private val boardInference = BoardInference()
  @Volatile private var askingLocalNetwork = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    boardInference.attach(webView)
    webView.addJavascriptInterface(LocalNetworkBridge(), "chessleafAndroid")
  }

  override fun onDestroy() {
    boardInference.close()
    super.onDestroy()
  }

  private fun hasLocalNetwork() =
    Build.VERSION.SDK_INT < 37 ||
      ContextCompat.checkSelfPermission(this, LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

  /** Lets the page ask before it talks to the paired computer. */
  inner class LocalNetworkBridge {
    /** "granted", "asking" while the system question is open, or "denied". */
    @JavascriptInterface
    fun localNetwork(): String = when {
      hasLocalNetwork() -> "granted"
      askingLocalNetwork -> "asking"
      else -> "denied"
    }

    @JavascriptInterface
    fun askLocalNetwork() {
      if (hasLocalNetwork() || askingLocalNetwork) return
      askingLocalNetwork = true
      runOnUiThread {
        try {
          requestPermissions(arrayOf(LOCAL_NETWORK)) { askingLocalNetwork = false }
        } catch (error: Exception) {
          askingLocalNetwork = false
        }
      }
    }
  }
}
