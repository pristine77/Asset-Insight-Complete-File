package expo.modules.reporttransfer

import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

class TransferHttpFailure(val status: Int, val code: String = "", val detail: String = "") : IOException("Report transfer request failed ($status)")
class TransferStopped : IOException("Report transfer stopped")
class TransferOriginalUnavailable : IOException("An original is missing, changed or inaccessible. Open the saved draft; originals were retained.")
/** Storage could not be reached before any body byte was sent (DNS, TLS, refused or blocked network). */
class TransferStorageUnreachable(cause: IOException) : IOException("Direct storage could not be reached", cause)

/**
 * Presigned storage PUT targets for one attempt, read from GET .../targets in pages of 100
 * (assetinsight-backend reportTransfer.controller.ts getReportTransferTargets). Each upload
 * URL is a bearer secret: it stays in memory only and is never logged, stored or shown.
 */
class TransferTargets(private val fetch: (String) -> JSONObject) {
    private class Entry(val target: JSONObject, val epoch: Int, val at: Long)
    private val cache = HashMap<String, Entry>()
    private var epoch = 0
    /** The server answered 404 (older backend): it issues no direct targets, so use the server route. */
    var unsupported = false
        private set
    /** This file's target; a fresh page read when [refresh], uncached or near expiry. Null if none was issued. */
    fun get(fileId: String, index: Int, refresh: Boolean = false): JSONObject? {
        if (unsupported) return null
        val since = epoch
        cache[fileId]?.let { if (!refresh && System.nanoTime() - it.at < FRESH_NANOS) return it.target }
        // The transfer manifest is the session manifest in the same order, so try this index's page first.
        val first = index - index % PAGE
        val next = load(first)
        fresh(fileId, since)?.let { return it }
        if (unsupported || (first == 0 && next == null)) return null
        // Orders differ: read every page once (6,000 files at most).
        var cursor: Int? = 0; var pages = 0
        while (cursor != null && !unsupported && pages++ < MAX_PAGES) cursor = if (cursor == first) next else load(cursor)
        return fresh(fileId, since)
    }
    private fun fresh(fileId: String, since: Int) = cache[fileId]?.takeIf { it.epoch > since }?.target
    /** Reads one page into the cache; returns the next cursor, or null after the last page. */
    private fun load(cursor: Int): Int? {
        if (unsupported) return null
        val page = try { fetch("targets?cursor=$cursor&limit=$PAGE") } catch (error: TransferHttpFailure) {
            if (error.status == 404) { unsupported = true; return null }
            throw error
        }
        epoch++
        val now = System.nanoTime(); val files = page.optJSONArray("files")
        if (files != null) for (position in 0 until files.length()) {
            val target = files.optJSONObject(position)?.let { normalize(it) } ?: continue
            cache[target.getString("fileId")] = Entry(target, epoch, now)
        }
        return page.optString("nextCursor").toIntOrNull()?.takeIf { it > cursor && it <= 999_999 }
    }
    /** Keeps only a well-formed HTTPS PUT whose issued headers are plain, preserve existing bytes, and carry no credentials. */
    private fun normalize(raw: JSONObject): JSONObject? {
        val fileId = raw.optString("fileId"); if (!IDENTITY.matches(fileId)) return null
        if (!raw.optString("method", "PUT").equals("PUT", ignoreCase = true)) return null
        val url = raw.optString("uploadUrl"); val parsed = Uri.parse(url)
        if (url.length > 8192 || parsed.scheme != "https" || parsed.host.isNullOrBlank() || parsed.userInfo != null || parsed.fragment != null) return null
        var contentType = raw.optString("contentType")
        val issued = raw.optJSONObject("headers") ?: return null; val headers = JSONObject()
        for (name in issued.keys()) {
            val value = issued.optString(name)
            if (!HEADER.matches(name) || name.lowercase() in FORBIDDEN || value.length > 1024 || value.any { it == '\r' || it == '\n' }) return null
            if (name.equals("content-type", ignoreCase = true)) { if (contentType.isBlank()) contentType = value } else headers.put(name, value)
        }
        // The backend signs If-None-Match so a stale or retried URL can never replace an accepted source.
        if (headers.keys().asSequence().none { it.equals("if-none-match", ignoreCase = true) && headers.getString(it) == "*" }) return null
        return JSONObject().put("fileId", fileId).put("uploadUrl", url).put("contentType", contentType).put("headers", headers)
    }
    private companion object {
        const val PAGE = 100
        const val MAX_PAGES = 61
        val FRESH_NANOS = TimeUnit.HOURS.toNanos(3) // Backend URLs live 4 h (UPLOAD_TARGET_TTL_SECONDS).
        val IDENTITY = Regex("[a-zA-Z0-9._:-]{1,160}")
        val HEADER = Regex("[A-Za-z0-9-]{1,128}")
        val FORBIDDEN = setOf("authorization", "proxy-authorization", "cookie", "host", "content-length", "transfer-encoding",
            "connection", "expect", "x-report-transfer-grant")
    }
}

/** Every byte streams from the original. No main bearer token, redirects, media logging or recompression. */
object TransferTransport {
    private val calls = ConcurrentHashMap<String, MutableSet<Call>>()
    private var client = OkHttpClient.Builder().connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS).writeTimeout(120, TimeUnit.SECONDS).callTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false).build()
    fun cancel(id: String) { synchronized(calls) { calls.remove(id)?.toList() }?.forEach { it.cancel() } }
    fun requireDurableOriginal(context: Context, media: JSONObject) {
        val uri = Uri.parse(media.getString("uri"))
        when (uri.scheme) {
            "file" -> {
                val file = File(uri.path ?: throw TransferOriginalUnavailable()).canonicalFile
                val roots = listOf(context.filesDir, context.noBackupFilesDir) + context.getExternalFilesDirs(null).filterNotNull()
                require(roots.any { file.path.startsWith(it.canonicalPath + File.separator) }) { "Save this original in the draft before starting background upload" }
                if (!file.isFile || file.length() != media.getLong("size")) throw TransferOriginalUnavailable()
            }
            "content" -> {
                val persisted = context.contentResolver.persistedUriPermissions.any { it.isReadPermission && (uri == it.uri || uri.toString().startsWith(it.uri.toString().trimEnd('/') + "/")) }
                val ownMedia = if (Build.VERSION.SDK_INT >= 29 && uri.authority == MediaStore.AUTHORITY) runCatching {
                    context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.OWNER_PACKAGE_NAME), null, null, null)?.use { it.moveToFirst() && it.getString(0) == context.packageName } == true
                }.getOrDefault(false) else false
                require(persisted || ownMedia) { "This gallery original needs to be saved in the draft before background upload" }
                original(context, media).use { } // Verify permission without copying or reading the whole original.
            }
            else -> throw TransferOriginalUnavailable()
        }
    }
    private fun original(context: Context, media: JSONObject): InputStream {
        val uri = Uri.parse(media.getString("uri"))
        return try {
            when (uri.scheme) {
                "file" -> {
                    val file = File(uri.path ?: throw TransferOriginalUnavailable())
                    if (!file.isFile || file.length() != media.getLong("size")) throw TransferOriginalUnavailable()
                    file.inputStream()
                }
                "content" -> context.contentResolver.openInputStream(uri) ?: throw TransferOriginalUnavailable()
                else -> throw TransferOriginalUnavailable()
            }
        } catch (_: SecurityException) { throw TransferOriginalUnavailable() }
          catch (_: java.io.FileNotFoundException) { throw TransferOriginalUnavailable() }
    }
    fun inspect(context: Context, media: JSONObject, assertCurrent: () -> Unit): String {
        val digest = MessageDigest.getInstance("SHA-256"); var length = 0L
        original(context, media).use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                assertCurrent(); val count = input.read(buffer); if (count < 0) break
                length += count; if (length > media.getLong("size")) throw TransferOriginalUnavailable()
                digest.update(buffer, 0, count)
            }
        }
        if (length != media.getLong("size")) throw TransferOriginalUnavailable()
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
    private fun request(context: Context, job: JSONObject, suffix: String, body: RequestBody?, assertCurrent: () -> Unit): JSONObject {
        require(suffix in setOf("status", "complete", "events") || suffix.matches(Regex("files/[a-zA-Z0-9._:-]+(?:/verify)?")) ||
            suffix.matches(Regex("targets\\?cursor=[0-9]{1,6}&limit=[0-9]{1,3}"))) { "Unsupported transfer route" }
        assertCurrent()
        val snapshot = job.getJSONObject("snapshot"); val id = job.getString("id")
        val authority = TransferStore.secret(context, "owner") ?: throw TransferStopped()
        if (authority.optString("ownerId") != snapshot.getString("ownerId")) throw TransferStopped()
        val grant = TransferStore.secret(context, id) ?: throw TransferHttpFailure(401)
        if (grant.optLong("expiresAt") <= System.currentTimeMillis() + 30_000L) throw TransferHttpFailure(401)
        val route = "/report-transfers/" + snapshot.getString("type") + "/" + snapshot.getString("sessionId") + "/" + suffix
        val request = Request.Builder().url(authority.getString("apiBaseUrl") + route).header("X-Report-Transfer-Grant", grant.getString("token"))
        val headers = authority.getJSONObject("headers"); headers.keys().forEach { request.header(it, headers.getString(it)) }
        if (body == null) request.get() else request.post(body)
        val call = client.newCall(request.build())
        synchronized(calls) { calls.getOrPut(id) { mutableSetOf() }.add(call) }
        try {
            assertCurrent()
            return call.execute().use { response ->
                assertCurrent()
                val input = response.body?.byteStream() ?: throw IOException("Empty transfer response")
                val bytes = input.use { stream ->
                    val output = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
                    while (true) { assertCurrent(); val count = stream.read(buffer); if (count < 0) break
                        if (output.size() + count > 2 * 1024 * 1024) throw IOException("Transfer response too large")
                        output.write(buffer, 0, count)
                    }; output.toByteArray()
                }
                val payload = try { JSONObject(String(bytes, Charsets.UTF_8)) } catch (_: Exception) { JSONObject() }
                if (!response.isSuccessful) throw TransferHttpFailure(response.code, payload.optString("code"))
                if (suffix == "complete") payload.optJSONObject("data") ?: payload
                else payload.optJSONObject("data") ?: throw IOException("Transfer response was incomplete")
            }
        } finally { synchronized(calls) { calls[id]?.let { it.remove(call); if (it.isEmpty()) calls.remove(id) } } }
    }
    fun json(context: Context, job: JSONObject, suffix: String, body: JSONObject?, assertCurrent: () -> Unit): JSONObject =
        request(context, job, suffix, body?.toString()?.toRequestBody("application/json".toMediaType()), assertCurrent)
    fun upload(context: Context, job: JSONObject, media: JSONObject, expectedHash: String, assertCurrent: () -> Unit): JSONObject {
        val body = object : RequestBody() {
            override fun contentType() = media.getString("type").toMediaType()
            override fun contentLength() = media.getLong("size")
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) {
                val digest = MessageDigest.getInstance("SHA-256"); var sent = 0L
                original(context, media).use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        assertCurrent(); val count = input.read(buffer); if (count < 0) break
                        sent += count; if (sent > contentLength()) throw TransferOriginalUnavailable()
                        digest.update(buffer, 0, count); sink.write(buffer, 0, count)
                    }
                }
                if (sent != contentLength() || digest.digest().joinToString("") { "%02x".format(it) } != expectedHash) throw TransferOriginalUnavailable()
                assertCurrent()
            }
        }
        return try {
            request(context, job, "files/" + media.getString("fileId"), MultipartBody.Builder().setType(MultipartBody.FORM)
                .addFormDataPart("file", media.getString("name"), body).build(), assertCurrent)
        } catch (error: TransferHttpFailure) {
            // The API proxy (production nginx) caps one request; a long walkthrough video exceeds it.
            if (error.status != 413) throw error
            throw TransferHttpFailure(413, "file_too_large", "\"" + media.getString("name").take(80) + "\" (" + (media.getLong("size") + 524_288) / 1_048_576 + " MB)")
        }
    }
    /**
     * Streams one original straight to its presigned storage target with exactly the issued
     * headers (no grant, device or Authorization header) and returns storage's HTTP status.
     * Throws [TransferStorageUnreachable] when no connection carried any body byte.
     */
    fun put(context: Context, job: JSONObject, media: JSONObject, expectedHash: String, target: JSONObject, assertCurrent: () -> Unit): Int {
        require(target.getString("fileId") == media.getString("fileId")) { "Upload target did not match this file" }
        assertCurrent()
        val id = job.getString("id"); val length = media.getLong("size")
        val type = target.optString("contentType").toMediaTypeOrNull() ?: media.getString("type").toMediaType()
        var started = false
        val body = object : RequestBody() {
            override fun contentType() = type
            override fun contentLength() = length
            override fun isOneShot() = true
            override fun writeTo(sink: BufferedSink) {
                started = true
                val digest = MessageDigest.getInstance("SHA-256"); var read = 0L
                var buffer = ByteArray(64 * 1024); var held = ByteArray(64 * 1024); var heldCount = 0
                original(context, media).use { input ->
                    while (true) {
                        assertCurrent(); val count = input.read(buffer); if (count < 0) break
                        read += count; if (read > length) throw TransferOriginalUnavailable()
                        digest.update(buffer, 0, count)
                        if (heldCount > 0) sink.write(held, 0, heldCount)
                        val swap = held; held = buffer; buffer = swap; heldCount = count
                    }
                }
                // Storage keeps the object once Content-Length bytes arrive, so the last chunk is
                // held back until the whole original matches its admitted hash.
                if (read != length || digest.digest().joinToString("") { "%02x".format(it) } != expectedHash) throw TransferOriginalUnavailable()
                assertCurrent()
                if (heldCount > 0) sink.write(held, 0, heldCount)
            }
        }
        val request = Request.Builder().url(target.getString("uploadUrl")).put(body)
        val headers = target.getJSONObject("headers"); headers.keys().forEach { request.header(it, headers.getString(it)) }
        val call = client.newCall(request.build())
        synchronized(calls) { calls.getOrPut(id) { mutableSetOf() }.add(call) }
        try {
            assertCurrent()
            val response = try { call.execute() } catch (error: IOException) {
                if (started || call.isCanceled() || error is TransferStopped || error is TransferOriginalUnavailable) throw error
                throw TransferStorageUnreachable(error)
            }
            return response.use { assertCurrent(); it.code }
        } finally { synchronized(calls) { calls[id]?.let { it.remove(call); if (it.isEmpty()) calls.remove(id) } } }
    }
}
