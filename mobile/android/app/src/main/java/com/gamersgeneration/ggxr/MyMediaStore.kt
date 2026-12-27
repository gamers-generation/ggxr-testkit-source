// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.Locale

/**
 * The "My media" files in app-private storage (filesDir/my-media/video and /music): names, size limits and the copy
 * (temp name, then rename). Pure java.io, so it has JVM unit tests. The limits mirror ANDROID_LIMITS in
 * core/media/mymedia.ts (mobile/src/my-media.test.ts keeps the two equal).
 */
object MyMediaStore {
    const val PER_FILE_LIMIT = 200L * 1024 * 1024
    const val TOTAL_LIMIT = 1024L * 1024 * 1024
    const val FREE_SPACE_MARGIN = 100L * 1024 * 1024
    const val PART_SUFFIX = ".ggxr-part"
    val VIDEO = setOf("mp4", "mkv", "webm", "mov")
    val MUSIC = setOf("m4a", "mp3", "wav", "flac", "opus")
    val KINDS = listOf("video", "music")

    class Refused(message: String) : IOException(message)
    class Cancelled : IOException("cancelled")

    data class Entry(val kind: String, val file: File)

    fun extension(name: String): String = name.substringAfterLast('.', "").lowercase(Locale.ROOT)

    /** "video" or "music" for a supported file name, else null. */
    fun kindOf(name: String): String? = when (extension(name)) {
        in VIDEO -> "video"
        in MUSIC -> "music"
        else -> null
    }

    /** A provider's display name as a plain file name: no folders, no control characters, not hidden, not too long. */
    fun safeName(display: String): String {
        val plain = display.replace(Regex("[\\\\/\\u0000-\\u001f:*?\"<>|]"), "_").trim().trimStart('.')
        val ext = extension(plain)
        val stem = if (ext.isEmpty()) plain else plain.dropLast(ext.length + 1)
        val cut = stem.take(100).trim().ifEmpty { "file" }
        return if (ext.isEmpty()) cut else "$cut.$ext"
    }

    fun uniqueName(dir: File, name: String): String {
        val ext = extension(name)
        val stem = name.dropLast(ext.length + 1)
        var out = name
        var i = 2
        while (File(dir, out).exists()) out = "$stem (${i++}).$ext"
        return out
    }

    fun files(root: File): List<Entry> = KINDS.flatMap { kind ->
        (File(root, kind).listFiles() ?: emptyArray())
            .filter { it.isFile && kindOf(it.name) != null }
            .sortedBy { it.name.lowercase(Locale.ROOT) }
            .map { Entry(kind, it) }
    }

    fun usedBytes(root: File): Long = files(root).sumOf { it.file.length() }

    /** Remove copies left behind when the app was killed. */
    fun cleanParts(root: File) {
        for (kind in KINDS) File(root, kind).listFiles()?.filter { it.name.endsWith(PART_SUFFIX) }?.forEach { it.delete() }
    }

    /** The file for (kind, name), only when it is a listed file directly in that folder. */
    fun resolve(root: File, kind: String, name: String): File? =
        files(root).firstOrNull { it.kind == kind && it.file.name == name }?.file

    fun sizeText(n: Long): String = when {
        n >= 1024L * 1024 * 1024 -> String.format(Locale.ROOT, "%.2f GB", n / (1024.0 * 1024 * 1024))
        n >= 1024 * 1024 -> "${(n + 512 * 1024) / (1024 * 1024)} MB"
        else -> "${(n + 1023) / 1024} KB"
    }

    /** Why a file of [size] bytes (-1 = the provider does not say) can't be copied in, or null. */
    fun refuseReason(name: String, size: Long, used: Long, free: Long): String? {
        if (kindOf(name) == null) return "$name: not a supported format (${(VIDEO + MUSIC).joinToString(", ")})."
        val known = maxOf(size, 0L)
        if (known > PER_FILE_LIMIT) return "$name is ${sizeText(known)}. The limit is ${sizeText(PER_FILE_LIMIT)} per file."
        if (used + known > TOTAL_LIMIT || used >= TOTAL_LIMIT) {
            return "$name does not fit: My media holds ${sizeText(used)} and the limit is ${sizeText(TOTAL_LIMIT)} in total."
        }
        if (known + FREE_SPACE_MARGIN > free) return "$name: not enough free space (${sizeText(free)} free)."
        return null
    }

    /**
     * Copy [input] into root/<kind> under a temp name, then rename. The limits are enforced on the bytes actually read,
     * so a wrong or missing declared size can't get past them. The temp file is removed on any failure or cancel.
     */
    fun copy(
        input: InputStream,
        root: File,
        name: String,
        size: Long,
        free: Long,
        cancelled: () -> Boolean,
        onProgress: (Long) -> Unit = {},
    ): File {
        val used = usedBytes(root)
        refuseReason(name, size, used, free)?.let { throw Refused(it) }
        val dir = File(root, kindOf(name)!!)
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("could not create the folder")
        val temp = File(dir, uniqueName(dir, name) + PART_SUFFIX)
        var done = 0L
        try {
            temp.outputStream().use { out ->
                val buffer = ByteArray(256 * 1024)
                while (true) {
                    if (cancelled()) throw Cancelled()
                    val n = input.read(buffer)
                    if (n < 0) break
                    done += n
                    refuseReason(name, done, used, Long.MAX_VALUE)?.let { throw Refused(it) }
                    out.write(buffer, 0, n)
                    onProgress(done)
                }
            }
            if (cancelled()) throw Cancelled()
            val target = File(dir, uniqueName(dir, name))
            if (!temp.renameTo(target)) throw IOException("could not finish the copy")
            return target
        } finally {
            temp.delete() // gone already after a successful rename
        }
    }
}
