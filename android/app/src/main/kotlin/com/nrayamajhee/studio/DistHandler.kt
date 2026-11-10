package com.nrayamajhee.studio

import android.content.res.AssetManager
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException

/**
 * Serves web-rust's build from `assets/web-rust`, as its `nginx.conf` does:
 * a folder gets its `index.html`, and a path that isn't a file gets the
 * page, since the app routes `/` and `/docs/...` itself, except under
 * `public/` and `rust-doc/`, where a missing file is missing.
 */
class DistHandler(private val assets: AssetManager) : WebViewAssetLoader.PathHandler {
  override fun handle(path: String): WebResourceResponse {
    val file = if (path.isEmpty() || path.endsWith('/')) "${path}index.html" else path
    open(file)?.let { return it }
    if (path.startsWith("public/") || path.startsWith("rust-doc/")) {
      return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }
    return open("index.html")!!
  }

  private fun open(file: String): WebResourceResponse? {
    val stream = try {
      assets.open("web-rust/$file", AssetManager.ACCESS_STREAMING)
    } catch (_: FileNotFoundException) {
      return null
    }
    val mime = MIME[file.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
    val text = mime.startsWith("text/") || mime == "image/svg+xml" || mime == "application/json"
    return WebResourceResponse(mime, if (text) "utf-8" else null, stream)
  }

  private companion object {
    // `WebAssembly.instantiateStreaming` refuses wasm served as anything
    // but application/wasm, which Android's own table doesn't know.
    val MIME = mapOf(
      "html" to "text/html",
      "js" to "text/javascript",
      "mjs" to "text/javascript",
      "css" to "text/css",
      "wasm" to "application/wasm",
      "json" to "application/json",
      "svg" to "image/svg+xml",
      "png" to "image/png",
      "webp" to "image/webp",
      "jpg" to "image/jpeg",
      "jpeg" to "image/jpeg",
      "gif" to "image/gif",
      "ico" to "image/x-icon",
      "woff" to "font/woff",
      "woff2" to "font/woff2",
      "ttf" to "font/ttf",
      "txt" to "text/plain",
      "md" to "text/plain",
    )
  }
}
