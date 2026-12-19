// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import java.math.BigInteger
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Edwards25519 arithmetic in plain BigInteger (affine coordinates). Slow but simple and exact; SPAKE2 needs only a few
 * scalar multiplications per pairing, so this costs tens of milliseconds. Pure Kotlin: no native code, so the APK stays
 * reproducible and the code runs in JVM unit tests.
 */
object Ed25519 {
    val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    /** Order of the prime-order subgroup (l). */
    val L: BigInteger = BigInteger.ONE.shiftLeft(252).add(BigInteger("27742317777372353535851937790883648493"))
    private val D: BigInteger = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P)
    private val SQRT_M1: BigInteger = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P)

    data class Point(val x: BigInteger, val y: BigInteger)

    val IDENTITY = Point(BigInteger.ZERO, BigInteger.ONE)
    /** Base point: y = 4/5, x even. */
    val B: Point = run {
        val y = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P)
        decode(encodeY(y, false)) ?: error("base point")
    }

    fun add(a: Point, b: Point): Point {
        val x1x2 = a.x.multiply(b.x).mod(P)
        val y1y2 = a.y.multiply(b.y).mod(P)
        val dxy = D.multiply(x1x2).mod(P).multiply(y1y2).mod(P)
        val x3 = a.x.multiply(b.y).add(a.y.multiply(b.x)).multiply(BigInteger.ONE.add(dxy).modInverse(P)).mod(P)
        // Twisted Edwards with a = -1: y3 = (y1 y2 + x1 x2) / (1 - d x1 x2 y1 y2). Complete for this curve.
        val y3 = y1y2.add(x1x2).multiply(BigInteger.ONE.subtract(dxy).mod(P).modInverse(P)).mod(P)
        return Point(x3, y3)
    }

    fun negate(a: Point): Point = Point(a.x.negate().mod(P), a.y)

    /** k * A for any k >= 0 (not reduced, so cofactor multiples behave exactly as in BoringSSL). */
    fun mul(k: BigInteger, a: Point): Point {
        require(k.signum() >= 0)
        var r = IDENTITY
        for (i in k.bitLength() - 1 downTo 0) {
            r = add(r, r)
            if (k.testBit(i)) r = add(r, a)
        }
        return r
    }

    fun encode(a: Point): ByteArray = encodeY(a.y, a.x.testBit(0))

    private fun encodeY(y: BigInteger, xOdd: Boolean): ByteArray {
        val out = ByteArray(32)
        val be = y.toByteArray()
        for (i in out.indices) {
            val j = be.size - 1 - i
            if (j >= 0) out[i] = be[j]
        }
        if (xOdd) out[31] = (out[31].toInt() or 0x80).toByte()
        return out
    }

    /** Standard Ed25519 point decoding; null when the bytes are not a curve point. */
    fun decode(s: ByteArray): Point? {
        if (s.size != 32) return null
        val sign = (s[31].toInt() ushr 7) and 1
        val yb = s.copyOf()
        yb[31] = (yb[31].toInt() and 0x7f).toByte()
        val y = leToBig(yb).mod(P)
        val y2 = y.multiply(y).mod(P)
        val u = y2.subtract(BigInteger.ONE).mod(P)
        val v = D.multiply(y2).add(BigInteger.ONE).mod(P)
        val x2 = u.multiply(v.modInverse(P)).mod(P)
        var x = x2.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P)
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) x = x.multiply(SQRT_M1).mod(P)
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) return null
        if ((if (x.testBit(0)) 1 else 0) != sign) x = x.negate().mod(P)
        return Point(x, y)
    }

    fun leToBig(le: ByteArray): BigInteger {
        val be = ByteArray(le.size)
        for (i in le.indices) be[i] = le[le.size - 1 - i]
        return BigInteger(1, be)
    }
}

/**
 * SPAKE2 over Edwards25519, matching BoringSSL's SPAKE2_* (crypto/curve25519/spake25519.c), which adbd's Wireless
 * debugging pairing uses (AOSP packages/modules/adb/pairing_auth). Written from the protocol, no code copied.
 *
 * - M and N are BoringSSL's points, derived from SHA-256("edwards25519 point generation seed (M)") / "(N)" (a unit test
 *   re-derives them).
 * - The private scalar is 8 * (random mod l) (BoringSSL's left_shift_3 clears the cofactor).
 * - The password scalar is SHA-512(password) mod l, then l, 2l, 4l are added as needed to make it a multiple of 8
 *   (BoringSSL's "password scalar hack", on by default and used by adbd).
 * - Key = SHA-512 over length-prefixed (8-byte little-endian) names, messages, the shared point and SHA-512(password).
 */
class Spake2(
    private val alice: Boolean,
    private val myName: ByteArray,
    private val theirName: ByteArray,
    private val random: SecureRandom = SecureRandom(),
) {
    private var privateKey: BigInteger = BigInteger.ZERO
    private var passwordScalar: BigInteger = BigInteger.ZERO
    private var passwordHash: ByteArray = ByteArray(0)
    private var myMsg: ByteArray = ByteArray(0)

    fun generateMessage(password: ByteArray): ByteArray {
        val r = ByteArray(64).also { random.nextBytes(it) }
        privateKey = Ed25519.leToBig(r).mod(Ed25519.L).shiftLeft(3)
        val p = Ed25519.mul(privateKey, Ed25519.B)
        passwordHash = MessageDigest.getInstance("SHA-512").digest(password)
        passwordScalar = passwordScalarOf(passwordHash)
        val mask = Ed25519.mul(passwordScalar, if (alice) M else N)
        myMsg = Ed25519.encode(Ed25519.add(p, mask))
        return myMsg.copyOf()
    }

    /** The 64-byte shared key, or null when the peer's message is not a curve point. */
    fun processMessage(theirMsg: ByteArray): ByteArray? {
        check(myMsg.isNotEmpty()) { "generateMessage first" }
        if (theirMsg.size != 32) return null
        val q = Ed25519.decode(theirMsg) ?: return null
        val peersMask = Ed25519.mul(passwordScalar, if (alice) N else M)
        val qExt = Ed25519.add(q, Ed25519.negate(peersMask))
        val shared = Ed25519.encode(Ed25519.mul(privateKey, qExt))
        val sha = MessageDigest.getInstance("SHA-512")
        fun upd(b: ByteArray) {
            val len = ByteArray(8)
            var n = b.size.toLong()
            for (i in 0 until 8) { len[i] = (n and 0xff).toByte(); n = n ushr 8 }
            sha.update(len); sha.update(b)
        }
        if (alice) { upd(myName); upd(theirName); upd(myMsg); upd(theirMsg) }
        else { upd(theirName); upd(myName); upd(theirMsg); upd(myMsg) }
        upd(shared)
        upd(passwordHash)
        return sha.digest()
    }

    companion object {
        val M: Ed25519.Point = Ed25519.decode(hex("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e"))!!
        val N: Ed25519.Point = Ed25519.decode(hex("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778"))!!

        fun passwordScalarOf(passwordHash: ByteArray): BigInteger {
            var s = Ed25519.leToBig(passwordHash).mod(Ed25519.L)
            var order = Ed25519.L
            for (bit in 0..2) {
                if (s.testBit(bit)) s = s.add(order)
                order = order.shiftLeft(1)
            }
            return s
        }

        fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    }
}
