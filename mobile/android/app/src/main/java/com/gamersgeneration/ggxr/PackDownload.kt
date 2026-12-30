// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * The public media pack in app-private storage (filesDir/packs/public): download from GitHub releases, resume, check
 * SHA-256, install, remove. Pure java.io / java.net, so it has JVM unit tests. The rules are the desktop app's
 * (app/dist/allowlist.ts, app/dist/installer.ts): https to four GitHub hosts only, checked again on every redirect.
 *
 * Files arrive in packs/public.download and move over in one step at the end, so a cancelled or failed update leaves the
 * installed pack as it was, and the next try goes on where this one stopped.
 */
class PackDownload(
    private val packs: File,
    private val userAgent: String,
    private val allowed: (URL) -> Boolean = ::isGitHub,
    private val margin: Long = FREE_MARGIN,
    private val retryDelayMs: Long = 1500,
) {
    class Cancelled : IOException("cancelled")
    class Refused(message: String) : IOException(message)
    /** Trouble that another try may solve (connection lost, server busy). */
    private class Retry(message: String) : IOException(message)

    data class Part(val url: String, val size: Long)
    data class Item(val path: String, val size: Long, val sha256: String, val parts: List<Part>)
    data class Installed(val version: String, val files: Map<String, Pair<Long, String>>) { val bytes: Long get() = files.values.sumOf { it.first } }

    val dir = File(packs, "public")
    private val staging = File(packs, "public.download")
    private val meta = File(dir, META)
    @Volatile private var cancelled = false
    @Volatile private var open: HttpURLConnection? = null

    fun cancel() { cancelled = true; try { open?.disconnect() } catch (_: Exception) { /* already closed */ } }
    fun reset() { cancelled = false }

    fun installed(): Installed? {
        val lines = try { meta.readLines() } catch (_: IOException) { return null }
        if (lines.isEmpty() || lines[0].isBlank()) return null
        val files = LinkedHashMap<String, Pair<Long, String>>()
        for (l in lines.drop(1)) {
            val f = l.split('\t')
            if (f.size != 3) continue
            files[f[0]] = (f[1].toLongOrNull() ?: return null) to f[2]
        }
        return Installed(lines[0], files)
    }

    /** Bytes of an unfinished download that the next try will use. */
    fun partialBytes(): Long = staging.walkTopDown().filter { it.isFile }.sumOf { it.length() }

    fun remove() { dir.deleteRecursively(); staging.deleteRecursively() }

    /** Text of a small JSON file. */
    fun text(url: String): String = connect(url, 0).let { c ->
        try {
            if (c.responseCode != 200) throw httpError(c)
            val out = java.io.ByteArrayOutputStream()
            c.inputStream.use { copy(it, JSON_LIMIT) { b, n -> out.write(b, 0, n) } }
            out.toString("UTF-8")
        } finally { c.disconnect(); open = null }
    }

    fun install(version: String, items: List<Item>, onProgress: (done: Long, total: Long, file: String) -> Unit): Installed {
        if (version.isBlank() || version.contains('\n') || items.isEmpty()) throw Refused("The pack list is empty.")
        for (i in items) check(i)
        val have = installed()?.files ?: emptyMap()
        // Unchanged since the installed version: stays where it is.
        val (kept, wanted) = items.partition { i -> have[i.path] == (i.size to i.sha256) && File(dir, i.path).length() == i.size }
        // Leftovers of a download of another version.
        val names = wanted.map { it.path }.toSet()
        staging.walkTopDown().filter { it.isFile && it.relativeTo(staging).invariantSeparatorsPath !in names }.toList().forEach { it.delete() }
        val total = items.sumOf { it.size }
        var done = kept.sumOf { it.size }
        val missing = wanted.sumOf { maxOf(0L, it.size - File(staging, it.path).length()) }
        packs.mkdirs()
        if (missing + margin > packs.usableSpace) throw Refused("Not enough free space: ${MyMediaStore.sizeText(missing + margin)} needed, ${MyMediaStore.sizeText(packs.usableSpace)} free.")
        for (i in wanted) {
            val before = done
            fetch(i) { n -> onProgress(before + n, total, i.path) }
            done += i.size
            onProgress(done, total, i.path)
        }
        if (cancelled) throw Cancelled()
        return finish(version, items, wanted)
    }

    private fun finish(version: String, items: List<Item>, fresh: List<Item>): Installed {
        meta.delete() // from here until it is written again the pack counts as not installed
        dir.mkdirs()
        for (i in fresh) {
            val to = File(dir, i.path)
            to.parentFile?.mkdirs()
            to.delete()
            if (!File(staging, i.path).renameTo(to)) throw IOException("could not move ${i.path} into place")
        }
        val names = items.map { it.path }.toSet()
        dir.walkTopDown().filter { it.isFile && it.relativeTo(dir).invariantSeparatorsPath !in names }.toList().forEach { it.delete() }
        val temp = File(dir, "$META.new")
        temp.writeText((listOf(version) + items.map { "${it.path}\t${it.size}\t${it.sha256}" }).joinToString("\n"))
        if (!temp.renameTo(meta)) throw IOException("could not finish the pack")
        staging.deleteRecursively()
        return installed() ?: throw IOException("could not finish the pack")
    }

    private fun check(i: Item) {
        val segs = i.path.split('/')
        if (i.path.contains('\\') || i.path.contains('\t') || i.path.contains('\n') || segs.any { it.isEmpty() || it == "." || it == ".." } || i.path.startsWith(".")) throw Refused("Unsafe file name in the pack list.")
        if (!i.sha256.matches(Regex("[0-9a-f]{64}")) || i.parts.isEmpty() || i.parts.any { it.size < 0 } || i.parts.sumOf { it.size } != i.size) throw Refused("The pack list is not valid (${i.path}).")
    }

    private fun fetch(i: Item, onBytes: (Long) -> Unit) {
        val file = File(staging, i.path)
        file.parentFile?.mkdirs()
        var failures = 0
        while (true) {
            if (cancelled) throw Cancelled()
            if (file.length() > i.size) file.delete()
            try {
                while (file.length() < i.size) nextPiece(i, file, onBytes)
                if (!file.exists()) file.createNewFile()
                if (sha256(file) == i.sha256) return
                file.delete()
                throw Retry("${i.path} arrived damaged")
            } catch (e: IOException) {
                if (cancelled) throw Cancelled()
                if (e is Refused || ++failures > RETRIES) throw e
                Thread.sleep(retryDelayMs * failures)
            }
        }
    }

    /** Append to [file] from the part its current length falls in. */
    private fun nextPiece(i: Item, file: File, onBytes: (Long) -> Unit) {
        val at = file.length()
        var start = 0L
        val part = i.parts.first { p -> if (at < start + p.size) true else { start += p.size; false } }
        val offset = at - start
        val c = connect(part.url, offset)
        try {
            val code = c.responseCode
            if (code == 416) { file.delete(); throw Retry("The server could not continue ${i.path}") }
            if (code != 200 && code != 206) throw httpError(c)
            val from = if (code == 206) at else start // a server that ignores the range sends the whole part again
            if (from != at) java.io.RandomAccessFile(file, "rw").use { it.setLength(from) }
            var n = from
            FileOutputStream(file, true).use { out ->
                c.inputStream.use { s -> copy(s, start + part.size - from) { b, len -> out.write(b, 0, len); n += len; onBytes(n) } }
            }
            if (n < start + part.size) throw Retry("The connection was lost")
        } finally { c.disconnect(); open = null }
    }

    private inline fun copy(input: InputStream, limit: Long, write: (ByteArray, Int) -> Unit) {
        val buffer = ByteArray(256 * 1024)
        var left = limit
        while (true) {
            if (cancelled) throw Cancelled()
            val n = input.read(buffer)
            if (n < 0) return
            left -= n
            if (left < 0) throw Refused("The server sent more data than expected.")
            write(buffer, n)
        }
    }

    private fun httpError(c: HttpURLConnection): IOException {
        val code = c.responseCode
        return when {
            code == 403 || code == 429 -> Refused("GitHub is limiting requests from this network right now. Try again in an hour.")
            code == 404 -> Refused("HTTP 404: not found on GitHub")
            code >= 500 -> Retry("GitHub answered with an error ($code)")
            else -> Refused("GitHub answered with an error ($code)")
        }
    }

    private fun connect(address: String, offset: Long): HttpURLConnection {
        var url = URL(address)
        for (hop in 0..MAX_REDIRECTS) {
            if (!allowed(url)) throw Refused("Blocked ${url.host}: the app only downloads from GitHub")
            val c = url.openConnection() as HttpURLConnection
            open = c
            c.instanceFollowRedirects = false
            c.connectTimeout = 20_000
            c.readTimeout = 30_000
            c.useCaches = false
            c.setRequestProperty("User-Agent", userAgent)
            c.setRequestProperty("Accept-Encoding", "identity")
            if (offset > 0) c.setRequestProperty("Range", "bytes=$offset-")
            if (c.responseCode !in listOf(301, 302, 303, 307, 308)) return c
            val to = c.getHeaderField("Location")
            c.disconnect()
            url = URL(url, to ?: throw Refused("The server sent a redirect with no address"))
        }
        throw Refused("Too many redirects")
    }

    companion object {
        const val FREE_MARGIN = 200L * 1024 * 1024
        const val JSON_LIMIT = 8L * 1024 * 1024
        const val META = ".hpdl-pack"
        private const val MAX_REDIRECTS = 5
        private const val RETRIES = 4
        private val HOSTS = setOf("api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com")

        fun isGitHub(u: URL): Boolean = u.protocol == "https" && u.port == -1 && u.userInfo == null && u.host.lowercase(java.util.Locale.ROOT) in HOSTS

        fun sha256(f: File): String {
            val d = MessageDigest.getInstance("SHA-256")
            f.inputStream().use { s ->
                val b = ByteArray(256 * 1024)
                while (true) { val n = s.read(b); if (n < 0) break; d.update(b, 0, n) }
            }
            return d.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
