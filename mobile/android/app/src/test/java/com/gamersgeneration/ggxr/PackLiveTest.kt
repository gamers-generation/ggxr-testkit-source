// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Opt-in (HPDL_LIVE=1): the real release on GitHub, redirects included. Fetches the list and one small file. */
class PackLiveTest {
    @Test fun readsTheReleaseAndInstallsASmallFile() {
        assumeTrue(System.getenv("HPDL_LIVE") == "1")
        val root = Files.createTempDirectory("live").toFile()
        val d = PackDownload(root, "HPDL-test", margin = 0)
        val releases = d.text("https://api.github.com/repos/gamers-generation/ggxr-media/releases")
        val list = Regex("https://github\\.com/[^\"]+/pack-manifest\\.json").find(releases)!!.value
        val m = Regex("\"path\":\\s*\"(manifest\\.json)\",\\s*\"size\":\\s*(\\d+),\\s*\"sha256\":\\s*\"([0-9a-f]{64})\",\\s*\"parts\":\\s*\\[\\s*\\{\\s*\"asset\":\\s*\"([^\"]+)\"").find(d.text(list))!!.groupValues
        val url = list.removeSuffix("pack-manifest.json") + m[4]
        val i = d.install("live", listOf(PackDownload.Item(m[1], m[2].toLong(), m[3], listOf(PackDownload.Part(url, m[2].toLong()))))) { _, _, _ -> }
        assertEquals(m[2].toLong(), i.bytes)
        root.deleteRecursively()
    }
}
