// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MyMediaStoreTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val roomy = 10L * 1024 * 1024 * 1024
    private fun bytes(n: Int) = ByteArray(n) { 7 }.inputStream()

    @Test
    fun copiesIntoTheKindFolderAndNumbersDuplicates() {
        val root = tmp.newFolder()
        val a = MyMediaStore.copy(bytes(10), root, "song.mp3", 10, roomy, { false })
        val b = MyMediaStore.copy(bytes(10), root, "song.mp3", 10, roomy, { false })
        MyMediaStore.copy(bytes(5), root, "clip.MP4", -1, roomy, { false })
        assertEquals("music", a.parentFile!!.name)
        assertEquals("song (2).mp3", b.name)
        assertEquals(25L, MyMediaStore.usedBytes(root))
        assertEquals(listOf("video", "music", "music"), MyMediaStore.files(root).map { it.kind })
    }

    @Test
    fun cancelLeavesNoFile() {
        val root = tmp.newFolder()
        var reads = 0
        assertThrows(MyMediaStore.Cancelled::class.java) {
            MyMediaStore.copy(bytes(1024 * 1024), root, "clip.mp4", -1, roomy, { reads++ > 0 })
        }
        assertEquals(0, java.io.File(root, "video").listFiles()!!.size)
    }

    @Test
    fun limitsAndFreeSpaceAreRefusedWithTheLimitInTheText() {
        val mb = 1024L * 1024
        val big = MyMediaStore.refuseReason("a.mp4", 201 * mb, 0, roomy)!!
        assertTrue(big, big.contains("200 MB per file"))
        assertNull(MyMediaStore.refuseReason("a.mp4", 200 * mb, 0, roomy))
        val full = MyMediaStore.refuseReason("a.mp4", 100 * mb, 1000 * mb, roomy)!!
        assertTrue(full, full.contains("1.00 GB in total"))
        assertNotNull(MyMediaStore.refuseReason("a.mp4", 100 * mb, 0, 150 * mb))
        assertNotNull(MyMediaStore.refuseReason("a.avi", 1, 0, roomy))
    }

    @Test
    fun aSizeTheProviderGotWrongCannotPassTheLimit() {
        val root = tmp.newFolder()
        val endless = object : java.io.InputStream() {
            override fun read(): Int = 0
            override fun read(b: ByteArray): Int = b.size
        }
        assertThrows(MyMediaStore.Refused::class.java) { MyMediaStore.copy(endless, root, "a.mp4", -1, roomy, { false }) }
        assertEquals(0, java.io.File(root, "video").listFiles()!!.size)
    }

    @Test
    fun namesStayInsideTheFolder() {
        assertEquals("_.._evil.mp4", MyMediaStore.safeName("../../evil.mp4"))
        assertEquals("mp3", MyMediaStore.safeName("   .mp3")) // no extension left: refused as unsupported
        val root = tmp.newFolder()
        MyMediaStore.copy(bytes(1), root, "a.mp3", 1, roomy, { false })
        assertNull(MyMediaStore.resolve(root, "music", "../music/a.mp3"))
        assertNotNull(MyMediaStore.resolve(root, "music", "a.mp3"))
    }
}
