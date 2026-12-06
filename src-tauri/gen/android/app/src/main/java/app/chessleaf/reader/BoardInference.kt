package app.chessleaf.reader

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.os.SystemClock
import android.util.Log
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/** Runs the same bundled model as the browser on the Android CPU. */
internal class BoardInference {
  private val executor = ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true }
  private var inactive: ScheduledFuture<*>? = null
  private var model: OrtSession? = null
  private val environment by lazy { OrtEnvironment.getEnvironment() }

  fun attach(webView: WebView) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return

    WebViewCompat.addWebMessageListener(
      webView, "chessleafBoardInference", setOf("http://tauri.localhost", "https://tauri.localhost")
    ) { view, message, _, mainFrame, reply ->
      if (mainFrame && message.type == WebMessageCompat.TYPE_ARRAY_BUFFER && !executor.isShutdown) {
        val bytes = message.arrayBuffer
        executor.execute { receive(view, reply, bytes) }
      }
    }
  }

  private fun receive(view: WebView, reply: JavaScriptReplyProxy, bytes: ByteArray) {
    inactive?.cancel(false)
    try {
      when {
        bytes.size == PLANE * 3 && model == null -> {
          view.post { reply.postMessage("load") }
        }
        bytes.size == PLANE * 3 -> {
          val start = SystemClock.elapsedRealtime()
          val result = infer(checkNotNull(model), bytes)
          Log.d(TAG, "Board inference: ${SystemClock.elapsedRealtime() - start} ms")
          view.post { reply.postMessage(result) }
        }
        bytes.size in 1_000_000..MAX_MODEL -> {
          release()
          val start = SystemClock.elapsedRealtime()
          model = OrtSession.SessionOptions().use { options ->
            options.setIntraOpNumThreads(2)
            options.addConfigEntry("session.intra_op.allow_spinning", "0")
            environment.createSession(bytes, options)
          }
          Log.d(TAG, "Model load: ${SystemClock.elapsedRealtime() - start} ms")
          view.post { reply.postMessage("ready") }
        }
        else -> view.post { reply.postMessage("error") }
      }
    } catch (error: Exception) {
      Log.w(TAG, "Native board inference failed", error)
      release()
      view.post { reply.postMessage("error") }
    } catch (error: LinkageError) {
      Log.w(TAG, "Native board runtime is unavailable", error)
      release()
      view.post { reply.postMessage("error") }
    } finally {
      if (!executor.isShutdown) inactive = executor.schedule(::release, 45, TimeUnit.SECONDS)
    }
  }

  private fun infer(session: OrtSession, rgb: ByteArray): ByteArray {
    val input = ByteBuffer.allocateDirect(PLANE * 3 * Float.SIZE_BYTES)
      .order(ByteOrder.nativeOrder()).asFloatBuffer()
    for (i in 0 until PLANE) {
      val pixel = i * 3
      input.put(i, (rgb[pixel].toInt() and 255) / 255f)
      input.put(i + PLANE, (rgb[pixel + 1].toInt() and 255) / 255f)
      input.put(i + 2 * PLANE, (rgb[pixel + 2].toInt() and 255) / 255f)
    }
    val shape = longArrayOf(1, 3, SIDE.toLong(), SIDE.toLong())
    OnnxTensor.createTensor(environment, input, shape).use { tensor ->
      session.run(mapOf("board" to tensor)).use { output ->
        // The wire reply holds little-endian probabilities and bounds, then the 8-bit mask.
        val result = ByteBuffer.allocate((CLASSES + 4) * Float.SIZE_BYTES + PLANE)
          .order(ByteOrder.LITTLE_ENDIAN)
        val probs = (output.get("probs").get() as OnnxTensor).floatBuffer
        val box = (output.get("box").get() as OnnxTensor).floatBuffer
        val mask = (output.get("mask").get() as OnnxTensor).floatBuffer
        repeat(CLASSES) { result.putFloat(probs.get()) }
        repeat(4) { result.putFloat(box.get()) }
        repeat(PLANE) { result.put((mask.get() * 255f).roundToInt().toByte()) }
        return result.array()
      }
    }
  }

  private fun release() {
    model?.close()
    model = null
  }

  fun close() {
    executor.execute {
      inactive?.cancel(false)
      release()
    }
    executor.shutdown()
  }

  private companion object {
    const val TAG = "ChessleafInference"
    const val SIDE = 512
    const val PLANE = SIDE * SIDE
    const val CLASSES = 64 * 13
    const val MAX_MODEL = 70 * 1024 * 1024
  }
}
