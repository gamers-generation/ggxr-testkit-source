// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPair
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.RSAPublicKey
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Pure (java.* only) pieces of the ADB Wireless debugging protocol, so they run in JVM unit tests. Written from the AOSP
 * protocol definitions (packages/modules/adb: protocol.txt, pairing_auth, pairing_connection, crypto/rsa_2048_key,
 * libcrypto_utils android_pubkey), Apache-2.0; no code copied.
 */
object AdbWire {
    // ---- pairing (adb pair) ------------------------------------------------------------------------------------------
    /** SPAKE2 identities, including the trailing NUL (adb passes sizeof() of the C string). */
    val CLIENT_NAME = "adb pair client\u0000".toByteArray(Charsets.US_ASCII)
    val SERVER_NAME = "adb pair server\u0000".toByteArray(Charsets.US_ASCII)
    /** RFC 5705 exporter label for the TLS keying material mixed into the SPAKE2 password (with its NUL). */
    const val EXPORTER_LABEL = "adb-label\u0000"
    const val EXPORTER_LENGTH = 64
    val HKDF_INFO = "adb pairing_auth aes-128-gcm key".toByteArray(Charsets.US_ASCII)

    const val PAIRING_VERSION = 1
    const val PACKET_SPAKE2_MSG = 0
    const val PACKET_PEER_INFO = 1
    const val PEER_INFO_SIZE = 8192
    const val PEER_RSA_PUB_KEY = 0
    const val PEER_DEVICE_GUID = 1
    private const val MAX_PAIRING_PAYLOAD = 2 * PEER_INFO_SIZE

    fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
        val prk = mac.doFinal(ikm)
        mac.init(SecretKeySpec(prk, "HmacSHA256"))
        val out = ByteArrayOutputStream()
        var t = ByteArray(0)
        var i = 1
        while (out.size() < length) {
            mac.update(t); mac.update(info); mac.update(i.toByte())
            t = mac.doFinal()
            out.write(t)
            i++
        }
        return out.toByteArray().copyOf(length)
    }

    /** AES-128-GCM with adb's nonces: a 64-bit little-endian message counter (one per direction) in a 12-byte nonce. */
    class PairingCipher(spakeKey: ByteArray) {
        private val key = SecretKeySpec(hkdfSha256(spakeKey, ByteArray(0), HKDF_INFO, 16), "AES")
        private var encSeq = 0L
        private var decSeq = 0L

        private fun nonce(seq: Long): ByteArray {
            val n = ByteArray(12)
            ByteBuffer.wrap(n).order(ByteOrder.LITTLE_ENDIAN).putLong(seq)
            return n
        }

        fun encrypt(plain: ByteArray): ByteArray {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, nonce(encSeq++)))
            return c.doFinal(plain)
        }

        /** Null when the tag does not verify (for the peer info: the pairing code was wrong). */
        fun decrypt(sealed: ByteArray): ByteArray? = try {
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, nonce(decSeq++)))
            c.doFinal(sealed)
        } catch (_: Exception) { null }
    }

    /** Pairing packet: version (1 byte), type (1 byte), payload size (u32 big-endian), payload. */
    fun writePairingPacket(out: OutputStream, type: Int, payload: ByteArray) {
        val h = ByteBuffer.allocate(6).order(ByteOrder.BIG_ENDIAN)
        h.put(PAIRING_VERSION.toByte()); h.put(type.toByte()); h.putInt(payload.size)
        out.write(h.array()); out.write(payload); out.flush()
    }

    fun readPairingPacket(input: InputStream): Pair<Int, ByteArray> {
        val d = DataInputStream(input)
        val h = ByteArray(6)
        d.readFully(h)
        val bb = ByteBuffer.wrap(h).order(ByteOrder.BIG_ENDIAN)
        val version = bb.get().toInt() and 0xff
        val type = bb.get().toInt() and 0xff
        val size = bb.getInt()
        if (version != PAIRING_VERSION) throw AdbException("Unknown pairing protocol version $version")
        if (size < 0 || size > MAX_PAIRING_PAYLOAD) throw AdbException("Pairing packet too large ($size bytes)")
        val p = ByteArray(size)
        d.readFully(p)
        return type to p
    }

    /** PeerInfo: type byte + 8191 data bytes, zero padded. */
    fun peerInfo(type: Int, data: ByteArray): ByteArray {
        require(data.size <= PEER_INFO_SIZE - 1)
        val out = ByteArray(PEER_INFO_SIZE)
        out[0] = type.toByte()
        System.arraycopy(data, 0, out, 1, data.size)
        return out
    }

    // ---- keys ----------------------------------------------------------------------------------------------------------
    /**
     * adb's public key text: base64 of the 524-byte android RSA public key struct (modulus size in words, n0inv,
     * modulus LE, R^2 mod n LE, exponent), a space, and a name. This is what the phone lists under "Paired devices".
     */
    fun adbPublicKey(pub: RSAPublicKey, name: String): ByteArray {
        val n = pub.modulus
        require(n.bitLength() == 2048) { "adb keys are RSA 2048" }
        val words = 64
        val bb = ByteBuffer.allocate(4 + 4 + 256 + 256 + 4).order(ByteOrder.LITTLE_ENDIAN)
        bb.putInt(words)
        val r32 = BigInteger.ONE.shiftLeft(32)
        val n0inv = n.mod(r32).modInverse(r32).negate().mod(r32)
        bb.putInt(n0inv.toLong().toInt())
        bb.put(toLe(n, 256))
        val rr = BigInteger.ONE.shiftLeft(4096).mod(n)
        bb.put(toLe(rr, 256))
        bb.putInt(pub.publicExponent.toInt())
        val b64 = Base64.getEncoder().encodeToString(bb.array())
        return "$b64 $name".toByteArray(Charsets.UTF_8)
    }

    fun toLe(v: BigInteger, len: Int): ByteArray {
        val be = v.toByteArray()
        val out = ByteArray(len)
        for (i in 0 until len) {
            val j = be.size - 1 - i
            if (j >= 0) out[i] = be[j]
        }
        return out
    }

    /**
     * Self-signed X.509 v3 certificate for the adb key (the TLS client certificate for pairing and for the encrypted
     * connection). adbd only compares the public key with its paired keys; the names and dates are fixed, and RSA
     * PKCS#1 v1.5 signing is deterministic, so the same key always gives the same certificate.
     */
    fun selfSignedCert(kp: KeyPair, commonName: String = "GGXR Test Kit"): X509Certificate {
        val sha256Rsa = Der.seq(Der.oid("1.2.840.113549.1.1.11"), Der.nul())
        val name = Der.seq(Der.set(Der.seq(Der.oid("2.5.4.3"), Der.utf8(commonName))))
        val validity = Der.seq(Der.utcTime("250101000000Z"), Der.utcTime("491231235959Z"))
        val tbs = Der.seq(
            Der.explicit(0, Der.int(BigInteger.valueOf(2))),
            Der.int(BigInteger.ONE),
            sha256Rsa,
            name,
            validity,
            name,
            kp.public.encoded, // SubjectPublicKeyInfo, already DER
        )
        val sig = Signature.getInstance("SHA256withRSA").run { initSign(kp.private); update(tbs); sign() }
        val cert = Der.seq(tbs, sha256Rsa, Der.bitString(sig))
        return CertificateFactory.getInstance("X.509").generateCertificate(cert.inputStream()) as X509Certificate
    }

    // ---- adb transport messages -------------------------------------------------------------------------------------
    const val A_CNXN = 0x4e584e43
    const val A_STLS = 0x534c5453
    const val A_AUTH = 0x48545541
    const val A_OPEN = 0x4e45504f
    const val A_OKAY = 0x59414b4f
    const val A_WRTE = 0x45545257
    const val A_CLSE = 0x45534c43
    const val A_VERSION = 0x01000001
    const val A_STLS_VERSION = 0x01000000
    const val MAX_PAYLOAD = 1024 * 1024

    class Message(val command: Int, val arg0: Int, val arg1: Int, val data: ByteArray = ByteArray(0)) {
        override fun toString(): String = "${name(command)}($arg0, $arg1, ${data.size} bytes)"
    }

    fun name(cmd: Int): String = when (cmd) {
        A_CNXN -> "CNXN"; A_STLS -> "STLS"; A_AUTH -> "AUTH"; A_OPEN -> "OPEN"
        A_OKAY -> "OKAY"; A_WRTE -> "WRTE"; A_CLSE -> "CLSE"; else -> "0x" + Integer.toHexString(cmd)
    }

    fun encode(m: Message): ByteArray {
        val bb = ByteBuffer.allocate(24 + m.data.size).order(ByteOrder.LITTLE_ENDIAN)
        var sum = 0
        for (b in m.data) sum += b.toInt() and 0xff
        bb.putInt(m.command).putInt(m.arg0).putInt(m.arg1).putInt(m.data.size).putInt(sum).putInt(m.command.inv())
        bb.put(m.data)
        return bb.array()
    }

    fun read(input: InputStream, maxPayload: Int = MAX_PAYLOAD): Message {
        val h = ByteArray(24)
        readFully(input, h)
        val bb = ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN)
        val cmd = bb.getInt(); val a0 = bb.getInt(); val a1 = bb.getInt(); val len = bb.getInt(); bb.getInt(); val magic = bb.getInt()
        if (magic != cmd.inv()) throw AdbException("Bad adb message header")
        if (len < 0 || len > maxPayload) throw AdbException("adb message too large ($len bytes)")
        val data = ByteArray(len)
        readFully(input, data)
        return Message(cmd, a0, a1, data)
    }

    private fun readFully(input: InputStream, b: ByteArray) {
        var off = 0
        while (off < b.size) {
            val n = input.read(b, off, b.size - off)
            if (n < 0) throw EOFException("adb connection closed")
            off += n
        }
    }
}

class AdbException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Just enough DER to build one certificate. */
object Der {
    private fun tlv(tag: Int, body: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(tag)
        val n = body.size
        when {
            n < 0x80 -> out.write(n)
            n < 0x100 -> { out.write(0x81); out.write(n) }
            n < 0x10000 -> { out.write(0x82); out.write(n ushr 8); out.write(n and 0xff) }
            else -> { out.write(0x83); out.write(n ushr 16); out.write((n ushr 8) and 0xff); out.write(n and 0xff) }
        }
        out.write(body)
        return out.toByteArray()
    }

    private fun cat(parts: Array<out ByteArray>): ByteArray {
        val out = ByteArrayOutputStream()
        for (p in parts) out.write(p)
        return out.toByteArray()
    }

    fun seq(vararg parts: ByteArray) = tlv(0x30, cat(parts))
    fun set(vararg parts: ByteArray) = tlv(0x31, cat(parts))
    fun int(v: BigInteger) = tlv(0x02, v.toByteArray())
    fun nul() = byteArrayOf(0x05, 0x00)
    fun utf8(s: String) = tlv(0x0c, s.toByteArray(Charsets.UTF_8))
    fun utcTime(s: String) = tlv(0x17, s.toByteArray(Charsets.US_ASCII))
    fun bitString(b: ByteArray) = tlv(0x03, byteArrayOf(0) + b)
    fun explicit(n: Int, inner: ByteArray) = tlv(0xa0 or n, inner)

    fun oid(dotted: String): ByteArray {
        val p = dotted.split('.').map { it.toLong() }
        val out = ByteArrayOutputStream()
        out.write((p[0] * 40 + p[1]).toInt())
        for (v in p.drop(2)) {
            val stack = ArrayList<Int>()
            var x = v
            stack.add((x and 0x7f).toInt())
            x = x ushr 7
            while (x > 0) { stack.add(((x and 0x7f) or 0x80).toInt()); x = x ushr 7 }
            for (i in stack.indices.reversed()) out.write(stack[i])
        }
        return tlv(0x06, out.toByteArray())
    }
}
