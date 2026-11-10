package com.nrayamajhee.studio

import android.content.ContentValues
import android.content.Context
import android.os.Environment
import android.provider.MediaStore
import java.io.IOException

/** Saves a file to Downloads/Studio, where a browser's download would go. */
fun saveToDownloads(context: Context, name: String, mime: String, bytes: ByteArray): Boolean {
  val resolver = context.contentResolver
  val values = ContentValues().apply {
    put(MediaStore.Downloads.DISPLAY_NAME, name)
    put(MediaStore.Downloads.MIME_TYPE, mime.ifEmpty { "application/octet-stream" })
    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Studio")
    put(MediaStore.Downloads.IS_PENDING, 1)
  }
  val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
  return try {
    resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: throw IOException("no stream for $uri")
    resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
    true
  } catch (_: IOException) {
    resolver.delete(uri, null, null)
    false
  }
}
