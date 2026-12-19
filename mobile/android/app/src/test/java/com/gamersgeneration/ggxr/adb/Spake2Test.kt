// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom

class Spake2Test {
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    /** RFC 8032 section 7.1, test 1: public key = clamp(SHA-512(secret)[0..32]) * B. Checks scalar mult and encoding. */
    @Test fun ed25519MatchesRfc8032() {
        val sk = Spake2.hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        val h = MessageDigest.getInstance("SHA-512").digest(sk).copyOf(32)
        h[0] = (h[0].toInt() and 248).toByte()
        h[31] = ((h[31].toInt() and 127) or 64).toByte()
        val a = Ed25519.mul(Ed25519.leToBig(h), Ed25519.B)
        assertEquals("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", hex(Ed25519.encode(a)))
    }

    @Test fun decodeEncodeRoundTripAndRejects() {
        val p = Ed25519.mul(BigInteger.valueOf(12345), Ed25519.B)
        assertEquals(p, Ed25519.decode(Ed25519.encode(p)))
        // y = 2 is not on the curve
        val bad = ByteArray(32).also { it[0] = 2 }
        assertNull(Ed25519.decode(bad))
        // l * B is the identity
        assertEquals(Ed25519.IDENTITY, Ed25519.mul(Ed25519.L, Ed25519.B))
    }

    /** M and N re-derived the way BoringSSL generated them: SHA-256 of the seed, re-hashed until it decodes. */
    @Test fun mAndNMatchBoringSslSeeds() {
        fun gen(seed: String): ByteArray {
            var v = MessageDigest.getInstance("SHA-256").digest(seed.toByteArray())
            while (Ed25519.decode(v) == null) v = MessageDigest.getInstance("SHA-256").digest(v)
            return v
        }
        assertArrayEquals(gen("edwards25519 point generation seed (M)"), Ed25519.encode(Spake2.M))
        assertArrayEquals(gen("edwards25519 point generation seed (N)"), Ed25519.encode(Spake2.N))
    }

    @Test fun passwordScalarIsMultipleOfEightAndCongruent() {
        val r = SecureRandom()
        repeat(20) {
            val h = ByteArray(64).also { r.nextBytes(it) }
            val s = Spake2.passwordScalarOf(h)
            assertEquals(0, s.mod(BigInteger.valueOf(8)).toInt())
            assertEquals(Ed25519.leToBig(h).mod(Ed25519.L), s.mod(Ed25519.L))
            assertTrue(s.bitLength() <= 256)
        }
    }

    @Test fun aliceAndBobAgreeOnlyWithTheSamePassword() {
        val pw = "123456".toByteArray() + ByteArray(64) { it.toByte() }
        val a = Spake2(true, AdbWire.CLIENT_NAME, AdbWire.SERVER_NAME)
        val b = Spake2(false, AdbWire.SERVER_NAME, AdbWire.CLIENT_NAME)
        val ma = a.generateMessage(pw); val mb = b.generateMessage(pw)
        val ka = a.processMessage(mb); val kb = b.processMessage(ma)
        assertNotNull(ka)
        assertEquals(64, ka!!.size)
        assertArrayEquals(ka, kb)

        val c = Spake2(true, AdbWire.CLIENT_NAME, AdbWire.SERVER_NAME)
        val d = Spake2(false, AdbWire.SERVER_NAME, AdbWire.CLIENT_NAME)
        val mc = c.generateMessage("123456".toByteArray()); val md = d.generateMessage("654321".toByteArray())
        assertFalse(c.processMessage(md)!!.contentEquals(d.processMessage(mc)!!))
    }

    @Test fun rejectsInvalidPeerMessage() {
        val a = Spake2(true, AdbWire.CLIENT_NAME, AdbWire.SERVER_NAME)
        a.generateMessage("000000".toByteArray())
        assertNull(a.processMessage(ByteArray(32).also { it[0] = 2 }))
        assertNull(a.processMessage(ByteArray(31)))
    }
}
