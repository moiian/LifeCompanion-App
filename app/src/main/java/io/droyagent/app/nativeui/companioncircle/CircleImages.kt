package io.droyagent.app.nativeui.companioncircle

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.LruCache
import io.droyagent.app.nativeui.media.NativeDraftMediaStore
import io.droyagent.app.nativeui.media.NativeMediaPolicy
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

/** A per-destination bitmap cache; no private path, credentials or original image go into a URL. */
internal class CircleImages(context: Context, private val api: CircleApi) {
    private val app = context.applicationContext
    private val importer = NativeDraftMediaStore(app)
    private val permits = Semaphore(2)
    private val cache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }

    fun invalidate() = cache.evictAll()

    // Some providers grant only an in-process read. Keep only grants acquired for this draft,
    // never release pre-existing app permissions, and never widen access beyond the selected URI.
    fun retain(raw: String): Boolean {
        if (!NativeMediaPolicy.contentUri(raw)) return false
        val uri = Uri.parse(raw)
        return try {
            val resolver = app.contentResolver
            if (resolver.persistedUriPermissions.any { it.uri == uri && it.isReadPermission }) false
            else { resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); true }
        } catch (_: SecurityException) { false } catch (_: IllegalArgumentException) { false }
    }
    fun release(raw: String) {
        try { app.contentResolver.releasePersistableUriPermission(Uri.parse(raw), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        catch (_: SecurityException) {} catch (_: IllegalArgumentException) {}
    }

    suspend fun media(m: CircleMedia): Bitmap? = if (m.missing) null else cached("media:" + m.id) {
        api.media(m.id)?.let { decode(it, 1280) }
    }
    suspend fun avatar(path: String): Bitmap? = cached("avatar:" + path) { decode(api.avatar(path), 192) }

    suspend fun preview(uri: String, large: Boolean): Bitmap? = cached("draft:$large:$uri") {
        if (!NativeMediaPolicy.contentUri(uri)) return@cached null
        val bound = if (large) 1280 else 360
        val source = ImageDecoder.createSource(app.contentResolver, Uri.parse(uri))
        ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            val w = info.size.width
            val h = info.size.height
            require(w > 0 && h > 0)
            val ratio = minOf(1.0, bound.toDouble() / maxOf(w, h))
            decoder.setTargetSize((w * ratio).roundToInt().coerceAtLeast(1), (h * ratio).roundToInt().coerceAtLeast(1))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
    }

    suspend fun upload(uri: String): CircleMedia = withContext(Dispatchers.IO) {
        if (!NativeMediaPolicy.contentUri(uri)) throw CircleFailure(CircleErrorKind.INVALID)
        val id = UUID.randomUUID().toString()
        try {
            // Existing importer validates file signatures and converts unsupported gallery formats.
            val item = importer.importSelection(id, listOf(Uri.parse(uri)), imagesOnly = true, remaining = 1).single()
            val bytes = importer.bytes(item)
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw CircleFailure(CircleErrorKind.INVALID)
            if (bytes.size <= 8 * 1024 * 1024 && maxOf(bounds.outWidth, bounds.outHeight) <= 8192 &&
                bounds.outWidth.toLong() * bounds.outHeight <= 16_000_000) {
                api.upload(item.mediaType, bytes)
            } else {
                val bmp = decode(bytes, 1280)
                try {
                    val encoded = ByteArrayOutputStream()
                    if (!bmp.compress(Bitmap.CompressFormat.PNG, 100, encoded)) throw CircleFailure(CircleErrorKind.INVALID)
                    api.upload("image/png", encoded.toByteArray())
                } finally { bmp.recycle() }
            }
        } finally {
            withContext(NonCancellable) { importer.removeImport(id) }
        }
    }

    private suspend fun cached(key: String, load: suspend () -> Bitmap?): Bitmap? {
        cache.get(key)?.let { return it }
        return try {
            withContext(Dispatchers.IO) {
                permits.withPermit { cache.get(key) ?: load()?.also { cache.put(key, it) } }
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { null }
    }
    private fun decode(data: ByteArray, bound: Int): Bitmap =
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) { decoder, info, _ ->
            val w = info.size.width
            val h = info.size.height
            require(w > 0 && h > 0)
            val ratio = minOf(1.0, bound.toDouble() / maxOf(w, h))
            decoder.setTargetSize((w * ratio).roundToInt().coerceAtLeast(1), (h * ratio).roundToInt().coerceAtLeast(1))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
}
