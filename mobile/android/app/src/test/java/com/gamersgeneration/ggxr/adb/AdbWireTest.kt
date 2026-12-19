// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPublicKey
import java.util.Base64

class AdbWireTest {
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    @Test fun hkdfMatchesRfc5869() {
        val ikm = ByteArray(22) { 0x0b }
        // Test case 3: no salt, no info (the pairing key uses an empty salt)
        assertEquals("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
            hex(AdbWire.hkdfSha256(ikm, ByteArray(0), ByteArray(0), 42)))
        // Test case 1
        assertEquals("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
            hex(AdbWire.hkdfSha256(ikm, Spake2.hex("000102030405060708090a0b0c"), Spake2.hex("f0f1f2f3f4f5f6f7f8f9"), 42)))
    }

    @Test fun pairingCipherRoundTripsWithCountersAndRejectsTampering() {
        val key = ByteArray(64) { it.toByte() }
        val a = AdbWire.PairingCipher(key)
        val b = AdbWire.PairingCipher(key)
        val m1 = a.encrypt("first".toByteArray())
        val m2 = a.encrypt("second".toByteArray())
        assertEquals(5 + 16, m1.size)
        assertArrayEquals("first".toByteArray(), b.decrypt(m1))
        assertArrayEquals("second".toByteArray(), b.decrypt(m2))
        // Same plaintext, different counter: different ciphertext
        val c = AdbWire.PairingCipher(key)
        assertTrue(!c.encrypt("x".toByteArray()).contentEquals(c.encrypt("x".toByteArray())))
        val d = AdbWire.PairingCipher(key)
        val t = a.encrypt("third".toByteArray()); t[0] = (t[0].toInt() xor 1).toByte()
        assertNull(d.decrypt(t))
        // Wrong key (wrong pairing code) fails
        assertNull(AdbWire.PairingCipher(ByteArray(64)).decrypt(AdbWire.PairingCipher(key).encrypt("x".toByteArray())))
    }

    @Test fun pairingPacketHeader() {
        val out = ByteArrayOutputStream()
        AdbWire.writePairingPacket(out, AdbWire.PACKET_PEER_INFO, byteArrayOf(1, 2, 3))
        assertEquals("010100000003010203", hex(out.toByteArray()))
        val (t, p) = AdbWire.readPairingPacket(ByteArrayInputStream(out.toByteArray()))
        assertEquals(AdbWire.PACKET_PEER_INFO, t)
        assertArrayEquals(byteArrayOf(1, 2, 3), p)
        val big = Spake2.hex("0100ffffffff")
        try { AdbWire.readPairingPacket(ByteArrayInputStream(big)); throw AssertionError("accepted") } catch (_: AdbException) { }
    }

    @Test fun peerInfoIsPadded() {
        val p = AdbWire.peerInfo(AdbWire.PEER_RSA_PUB_KEY, "abc".toByteArray())
        assertEquals(8192, p.size)
        assertEquals(0, p[0].toInt())
        assertEquals('a'.code, p[1].toInt())
        assertEquals(0, p[4].toInt())
    }

    @Test fun adbPublicKeyStruct() {
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val pub = kp.public as RSAPublicKey
        val text = String(AdbWire.adbPublicKey(pub, "ggxr-test-kit"))
        val parts = text.split(' ')
        assertEquals("ggxr-test-kit", parts[1])
        val raw = Base64.getDecoder().decode(parts[0])
        assertEquals(524, raw.size)
        val bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(64, bb.getInt())
        val n0inv = bb.getInt().toLong() and 0xffffffffL
        val mod = ByteArray(256).also { bb.get(it) }
        val rr = ByteArray(256).also { bb.get(it) }
        assertEquals(65537, bb.getInt())
        assertEquals(pub.modulus, Ed25519.leToBig(mod))
        val r32 = BigInteger.ONE.shiftLeft(32)
        // n0inv = -1/n mod 2^32
        assertEquals(r32.subtract(BigInteger.ONE), pub.modulus.multiply(BigInteger.valueOf(n0inv)).mod(r32))
        assertEquals(BigInteger.ONE.shiftLeft(4096).mod(pub.modulus), Ed25519.leToBig(rr))
    }

    @Test fun selfSignedCertParsesAndVerifies() {
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        val c = AdbWire.selfSignedCert(kp)
        c.verify(kp.public)
        assertEquals(kp.public, c.publicKey)
        assertEquals(3, c.version)
        assertTrue(c.subjectX500Principal.name.contains("CN=GGXR Test Kit"))
        // Deterministic: the same key gives the same certificate
        assertArrayEquals(c.encoded, AdbWire.selfSignedCert(kp).encoded)
    }

    @Test fun adbMessageRoundTrip() {
        val m = AdbWire.Message(AdbWire.A_OPEN, 1, 0, "exec:x\u0000".toByteArray())
        val enc = AdbWire.encode(m)
        assertEquals(24 + 7, enc.size)
        val bb = ByteBuffer.wrap(enc).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(AdbWire.A_OPEN, bb.getInt(0))
        assertEquals(AdbWire.A_OPEN.inv(), bb.getInt(20))
        val back = AdbWire.read(ByteArrayInputStream(enc))
        assertEquals(m.command, back.command)
        assertEquals(1, back.arg0)
        assertArrayEquals(m.data, back.data)
        enc[20] = 0
        try { AdbWire.read(ByteArrayInputStream(enc)); throw AssertionError("accepted bad magic") } catch (_: AdbException) { }
    }

    @Test fun derOid() {
        assertEquals("06092a864886f70d01010b", hex(Der.oid("1.2.840.113549.1.1.11")))
        assertEquals("0603550403", hex(Der.oid("2.5.4.3")))
    }
}
