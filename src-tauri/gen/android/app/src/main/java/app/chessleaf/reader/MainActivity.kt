package app.chessleaf.reader

import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import java.security.MessageDigest
import kotlin.concurrent.thread

/** Android 17 keeps apps off the local network until the user allows it; sync needs it. */
private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

class MainActivity : TauriActivity() {
  private val boardInference = BoardInference()
  @Volatile private var askingLocalNetwork = false
  /** The library id (start of the SHA-256) of the book whose file is to go. */
  private var bookToDelete = ""
  @Volatile private var bookFile = "cancelled"
  private val pickBookFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
    val expected = bookToDelete
    if (uri == null) bookFile = "cancelled"
    else thread {
      bookFile = try {
        val digest = MessageDigest.getInstance("SHA-256")
        contentResolver.openInputStream(uri)!!.use { input ->
          val buffer = ByteArray(1 shl 16)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            digest.update(buffer, 0, read)
          }
        }
        val id = digest.digest().joinToString("") { "%02x".format(it) }.take(20)
        if (id != expected) "different"
        else if (DocumentsContract.deleteDocument(contentResolver, uri)) "deleted"
        else "failed"
      } catch (error: Exception) {
        "failed"
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    boardInference.attach(webView)
    webView.addJavascriptInterface(AppBridge(), "chessleafAndroid")
  }

  override fun onDestroy() {
    boardInference.close()
    super.onDestroy()
  }

  private fun hasLocalNetwork() =
    Build.VERSION.SDK_INT < 37 ||
      ContextCompat.checkSelfPermission(this, LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

  /** What the page asks of Android: reaching the paired computer, and deleting a book's file. */
  inner class AppBridge {
    /** Ask the reader for this book's file and delete it if it is the same one. */
    @JavascriptInterface
    fun deleteBookFile(bookId: String) {
      bookFile = "asking"
      runOnUiThread {
        bookToDelete = bookId
        try {
          pickBookFile.launch(arrayOf("application/pdf", "application/epub+zip", "application/x-mobipocket-ebook", "application/octet-stream"))
        } catch (error: Exception) {
          bookFile = "failed"
        }
      }
    }

    /** "asking" while the picker is open, then "deleted", "cancelled", "different" or "failed". */
    @JavascriptInterface
    fun bookFileResult(): String = bookFile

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
