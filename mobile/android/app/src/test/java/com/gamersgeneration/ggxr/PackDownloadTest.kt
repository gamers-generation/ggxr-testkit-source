// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.net.URL
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class PackDownloadTest {
    private lateinit var srv: HttpServer
    private lateinit var root: File
    private val bodies = HashMap<String, ByteArray>()
    private val hits = ArrayList<String>()
    /** Paths whose next answer stops after this many bytes. */
    private val cut = HashMap<String, Int>()
    private var ranges = true
    private val base get() = "http://127.0.0.1:${srv.address.port}"

    @Before fun start() {
        root = Files.createTempDirectory("pack").toFile()
        srv = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        srv.createContext("/") { x ->
            val p = x.requestURI.path
            val range = x.requestHeaders.getFirst("Range")
            hits.add(p + (range?.let { " $it" } ?: ""))
            val body = bodies[p]
            when {
                p.startsWith("/go") -> { x.responseHeaders.add("Location", p.removePrefix("/go").ifEmpty { "https://example.com/x" }); x.sendResponseHeaders(302, -1) }
                body == null -> x.sendResponseHeaders(404, -1)
                else -> {
                    val from = if (range != null && ranges) range.removePrefix("bytes=").removeSuffix("-").toInt() else 0
                    val part = body.copyOfRange(from, body.size)
                    x.sendResponseHeaders(if (from > 0) 206 else 200, part.size.toLong())
                    val n = cut.remove(p)
                    try { x.responseBody.write(part, 0, n ?: part.size) } catch (_: Exception) { }
                }
            }
            try { x.close() } catch (_: Exception) { }
        }
        srv.start()
    }
    @After fun stop() { srv.stop(0); root.deleteRecursively() }

    private fun make(margin: Long = 0) = PackDownload(root, "test", { it.host == "127.0.0.1" }, margin, 1)
    private fun sha(b: ByteArray): String { val f = File.createTempFile("sha", null); f.writeBytes(b); return PackDownload.sha256(f).also { f.delete() } }
    private fun item(path: String, vararg parts: ByteArray): PackDownload.Item {
        val whole = parts.fold(ByteArray(0)) { a, b -> a + b }
        return PackDownload.Item(path, whole.size.toLong(), sha(whole), parts.mapIndexed { i, b -> val p = "/${path.replace('/', '_')}.$i"; bodies[p] = b; PackDownload.Part(base + p, b.size.toLong()) })
    }
    private fun bytes(n: Int, seed: Int) = ByteArray(n) { ((it * 31 + seed) % 251).toByte() }

    @Test fun installsJoinsPartsAndReportsProgress() {
        val d = make()
        var last = 0L
        val i = d.install("1", listOf(item("manifest.json", bytes(50, 1)), item("video/a.mp4", bytes(700_000, 2), bytes(300_000, 3)))) { done, total, _ -> assertTrue(done in last..total); last = done }
        assertEquals(1_000_050L, last)
        assertEquals("1", i.version)
        assertEquals(1_000_050L, i.bytes)
        assertTrue(File(d.dir, "video/a.mp4").readBytes().contentEquals(bytes(700_000, 2) + bytes(300_000, 3)))
        assertEquals(0L, d.partialBytes())
    }

    @Test fun aLostConnectionContinuesWhereItStopped() {
        val a = item("a.bin", bytes(600_000, 4))
        cut["/a.bin.0"] = 200_000
        make().install("1", listOf(a)) { _, _, _ -> }
        assertEquals("/a.bin.0", hits[0])
        assertTrue(hits[1], hits[1].startsWith("/a.bin.0 bytes=") && !hits[1].endsWith("=0-"))
    }

    @Test fun aServerWithoutRangesStartsThePartAgain() {
        ranges = false
        val a = item("a.bin", bytes(1000, 1), bytes(600_000, 4))
        cut["/a.bin.1"] = 200_000
        val d = make()
        d.install("1", listOf(a)) { _, _, _ -> }
        assertEquals(601_000L, File(d.dir, "a.bin").length())
    }

    @Test fun cancelKeepsThePartialFileAndTheOldPack() {
        val d = make()
        d.install("1", listOf(item("a.bin", bytes(10, 1)))) { _, _, _ -> }
        val next = listOf(item("a.bin", bytes(900_000, 2)))
        try { d.install("2", next) { _, _, _ -> d.cancel() }; fail() } catch (_: PackDownload.Cancelled) { }
        assertEquals("1", d.installed()!!.version)
        assertEquals(10L, File(d.dir, "a.bin").length())
        assertTrue(d.partialBytes() > 0)
        d.reset()
        d.install("2", next) { _, _, _ -> }
        assertTrue(hits.last(), hits.last().contains("bytes="))
        assertEquals(900_000L, d.installed()!!.bytes)
    }

    @Test fun anUpdateFetchesOnlyWhatChangedAndDropsOldFiles() {
        val d = make()
        val same = item("same.bin", bytes(100, 1))
        d.install("1", listOf(same, item("old.bin", bytes(100, 2)))) { _, _, _ -> }
        hits.clear()
        d.install("2", listOf(same, item("new.bin", bytes(100, 3)))) { _, _, _ -> }
        assertEquals(listOf("/new.bin.0"), hits)
        assertFalse(File(d.dir, "old.bin").exists())
        assertTrue(File(d.dir, "same.bin").exists())
    }

    @Test fun aWrongChecksumIsNeverInstalled() {
        val d = make()
        val bad = item("a.bin", bytes(100, 1)).copy(sha256 = "0".repeat(64))
        try { d.install("1", listOf(bad)) { _, _, _ -> }; fail() } catch (e: java.io.IOException) { assertTrue(e.message!!, e.message!!.contains("damaged")) }
        assertNull(d.installed())
        assertFalse(File(d.dir, "a.bin").exists())
    }

    @Test fun refusesUnsafeNamesOtherHostsAndAFullDisk() {
        val d = make()
        for (p in listOf("../x", "a/../../x", "/x", "a\\b", ".hpdl-pack", "")) {
            try { d.install("1", listOf(item("ok", bytes(1, 1)).copy(path = p))) { _, _, _ -> }; fail(p) } catch (_: PackDownload.Refused) { }
        }
        try { d.text("$base/go"); fail() } catch (e: PackDownload.Refused) { assertTrue(e.message!!.contains("example.com")) }
        try { make(Long.MAX_VALUE / 2).install("1", listOf(item("a", bytes(9, 1)))) { _, _, _ -> }; fail() } catch (e: PackDownload.Refused) { assertTrue(e.message!!.contains("free space")) }
        bodies["/j"] = "{}".toByteArray()
        assertEquals("{}", d.text("$base/go/j"))
    }

    @Test fun onlyGitHubOverHttps() {
        for (ok in listOf("https://api.github.com/x", "https://github.com/a/b", "https://release-assets.githubusercontent.com/z")) assertTrue(PackDownload.isGitHub(URL(ok)))
        for (no in listOf("http://github.com/", "https://github.com.evil.test/", "https://user@github.com/", "https://github.com:8443/", "https://example.com/")) assertFalse(no, PackDownload.isGitHub(URL(no)))
    }

    @Test fun removeDeletesEverything() {
        val d = make()
        d.install("1", listOf(item("a.bin", bytes(10, 1)))) { _, _, _ -> }
        d.remove()
        assertNull(d.installed())
        assertFalse(d.dir.exists())
    }
}
