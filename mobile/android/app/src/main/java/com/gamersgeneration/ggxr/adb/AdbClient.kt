// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import android.content.Context
import android.net.ssl.SSLSockets
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.EOFException
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Principal
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.security.interfaces.RSAPublicKey
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager

/**
 * The app's own adb key (RSA 2048). The private key is stored in no-backup app storage, encrypted with an AES-GCM key
 * that lives in the Android Keystore, so a copied file is useless without this install. Pairing registers the public key
 * with the phone's adbd ("Paired devices" lists it as ggxr-test-kit); later connections reuse it, so a reboot needs no new
 * pairing (Wireless debugging must be switched on again, though).
 */
class AdbKeyStore(context: Context) {
    private val dir = File(context.noBackupFilesDir, "adb")
    private val privFile = File(dir, "key.enc")
    private val pubFile = File(dir, "key.pub")

    val exists: Boolean get() = privFile.isFile && pubFile.isFile

    fun loadOrCreate(): KeyPair {
        if (exists) {
            try { return load() } catch (_: Exception) { /* keystore key gone (restore, OS reset): make a new pair */ }
        }
        val kpg = KeyPairGenerator.getInstance("RSA")
        kpg.initialize(2048)
        val kp = kpg.generateKeyPair()
        dir.mkdirs()
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, wrapKey(create = true))
        val sealed = c.doFinal(kp.private.encoded)
        privFile.writeBytes(byteArrayOf(c.iv.size.toByte()) + c.iv + sealed)
        pubFile.writeBytes(kp.public.encoded)
        return kp
    }

    private fun load(): KeyPair {
        val blob = privFile.readBytes()
        val ivLen = blob[0].toInt()
        val iv = blob.copyOfRange(1, 1 + ivLen)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, wrapKey(create = false), GCMParameterSpec(128, iv))
        val priv = c.doFinal(blob.copyOfRange(1 + ivLen, blob.size))
        val kf = KeyFactory.getInstance("RSA")
        return KeyPair(kf.generatePublic(X509EncodedKeySpec(pubFile.readBytes())), kf.generatePrivate(PKCS8EncodedKeySpec(priv)))
    }

    /** Deletes the key pair. The phone keeps listing it under Paired devices until "Forget" there. */
    fun forget() {
        privFile.delete(); pubFile.delete()
        try { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(WRAP_ALIAS) } catch (_: Exception) { }
    }

    private fun wrapKey(create: Boolean): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(WRAP_ALIAS, null) as? SecretKey)?.let { return it }
        if (!create) throw IllegalStateException("wrap key missing")
        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        kg.init(KeyGenParameterSpec.Builder(WRAP_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build())
        return kg.generateKey()
    }

    companion object {
        private const val WRAP_ALIAS = "ggxr_adb_wrap"
        const val KEY_NAME = "ggxr-test-kit"
    }
}

/** TLS 1.3 with the adb key as the client certificate. The phone's certificate is not checked: adb does not either;
 *  pairing is bound to the TLS session by the exported keying material in SPAKE2, and every connection goes to
 *  127.0.0.1 (this phone's own adbd), never over the network. */
object AdbTls {
    fun context(kp: KeyPair): SSLContext {
        val cert = AdbWire.selfSignedCert(kp)
        val km = object : X509ExtendedKeyManager() {
            override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?) = arrayOf(ALIAS)
            override fun chooseClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?) = ALIAS
            override fun chooseEngineClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, engine: SSLEngine?) = ALIAS
            override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? = null
            override fun chooseServerAlias(keyType: String?, issuers: Array<out Principal>?, socket: Socket?): String? = null
            override fun getCertificateChain(alias: String?): Array<X509Certificate> = arrayOf(cert)
            override fun getPrivateKey(alias: String?): PrivateKey = kp.private
        }
        @Suppress("CustomX509TrustManager")
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
        }
        val ctx = SSLContext.getInstance("TLSv1.3")
        ctx.init(arrayOf(km), arrayOf(tm), SecureRandom())
        return ctx
    }

    fun wrap(ctx: SSLContext, raw: Socket, port: Int): SSLSocket {
        val s = ctx.socketFactory.createSocket(raw, LOOPBACK, port, true) as SSLSocket
        s.useClientMode = true
        s.enabledProtocols = arrayOf("TLSv1.3")
        s.startHandshake()
        return s
    }

    private const val ALIAS = "adb"
    const val LOOPBACK = "127.0.0.1"
}

/** `adb pair` against this phone's own Wireless debugging pairing service (Android 11+). */
object AdbPairing {
    /** Throws AdbException with a plain-language message; returns normally when the phone accepted the key. */
    fun pair(kp: KeyPair, port: Int, code: String) {
        if (!Regex("^[0-9]{6}$").matches(code)) throw AdbException("The pairing code is the 6 digits shown on the phone.")
        val raw = Socket()
        try {
            raw.connect(InetSocketAddress(AdbTls.LOOPBACK, port), 5000)
            raw.soTimeout = 15000
            val ssl = try { AdbTls.wrap(AdbTls.context(kp), raw, port) } catch (e: Exception) {
                throw AdbException("The pairing port did not accept a secure connection. Check the port number.", e)
            }
            if (!SSLSockets.isSupportedSocket(ssl)) throw AdbException("This phone's TLS library cannot export keying material.")
            val ekm = SSLSockets.exportKeyingMaterial(ssl, AdbWire.EXPORTER_LABEL, null, AdbWire.EXPORTER_LENGTH)
                ?: throw AdbException("Could not derive the pairing key from the secure connection.")
            val input = ssl.inputStream
            val out = ssl.outputStream
            val spake = Spake2(true, AdbWire.CLIENT_NAME, AdbWire.SERVER_NAME)
            AdbWire.writePairingPacket(out, AdbWire.PACKET_SPAKE2_MSG, spake.generateMessage(code.toByteArray(Charsets.US_ASCII) + ekm))
            val (t1, theirMsg) = AdbWire.readPairingPacket(input)
            if (t1 != AdbWire.PACKET_SPAKE2_MSG) throw AdbException("Unexpected pairing reply.")
            val key = spake.processMessage(theirMsg) ?: throw AdbException("The phone sent an invalid pairing message.")
            val cipher = AdbWire.PairingCipher(key)
            val mine = AdbWire.peerInfo(AdbWire.PEER_RSA_PUB_KEY, AdbWire.adbPublicKey(kp.public as RSAPublicKey, AdbKeyStore.KEY_NAME))
            AdbWire.writePairingPacket(out, AdbWire.PACKET_PEER_INFO, cipher.encrypt(mine))
            val (t2, theirs) = try { AdbWire.readPairingPacket(input) } catch (e: EOFException) {
                throw AdbException("Wrong pairing code. Tap \"Pair device with pairing code\" again and type the new code.", e)
            }
            if (t2 != AdbWire.PACKET_PEER_INFO) throw AdbException("Unexpected pairing reply.")
            cipher.decrypt(theirs) ?: throw AdbException("Wrong pairing code.")
        } catch (e: SocketTimeoutException) {
            throw AdbException("The pairing service did not answer. The code may have expired; open the pairing dialog again.", e)
        } catch (e: java.net.ConnectException) {
            throw AdbException("Nothing is listening on port $port. Use the port shown in the pairing dialog (it changes every time).", e)
        } finally {
            try { raw.close() } catch (_: Exception) { }
        }
    }
}

/**
 * One adb connection to 127.0.0.1:<Wireless debugging port> with one exec stream (the helper). Deliberately has no
 * general "run a shell command" method: the only service it opens is the one command the caller passes to [open], and
 * the plugin passes only the fixed helper launch line.
 */
class AdbConnection private constructor(private val raw: Socket, private val input: InputStream, private val out: OutputStream, private val maxData: Int) {
    private val writeLock = Any()
    private var localId = 0
    @Volatile private var remoteId = 0
    private val okToWrite = Semaphore(0)
    private val opened = LinkedBlockingQueue<AdbWire.Message>()
    @Volatile var closed = false; private set
    private var onData: ((ByteArray) -> Unit)? = null
    private var onClose: (() -> Unit)? = null

    private fun send(m: AdbWire.Message) = synchronized(writeLock) { out.write(AdbWire.encode(m)); out.flush() }

    /** Opens `exec:<command>` and starts the reader thread. [data] gets the stream's output, [closed] its end. */
    fun open(command: String, data: (ByteArray) -> Unit, closed: () -> Unit) {
        onData = data; onClose = closed
        localId = 1
        send(AdbWire.Message(AdbWire.A_OPEN, localId, 0, "exec:$command\u0000".toByteArray(Charsets.UTF_8)))
        Thread({ readLoop() }, "ggxr-adb-reader").apply { isDaemon = true; start() }
        val m = opened.poll(10, TimeUnit.SECONDS) ?: throw AdbException("The phone did not open the helper stream.")
        if (m.command != AdbWire.A_OKAY) throw AdbException("The phone refused to start the helper.")
        remoteId = m.arg0
        okToWrite.release()
    }

    fun write(bytes: ByteArray) {
        var off = 0
        while (off < bytes.size) {
            if (closed) throw AdbException("The helper connection is closed.")
            if (!okToWrite.tryAcquire(10, TimeUnit.SECONDS)) throw AdbException("The helper stopped reading.")
            val n = minOf(maxData, bytes.size - off)
            send(AdbWire.Message(AdbWire.A_WRTE, localId, remoteId, bytes.copyOfRange(off, off + n)))
            off += n
        }
    }

    private fun readLoop() {
        try {
            while (!closed) {
                val m = AdbWire.read(input, maxData + 4096)
                when (m.command) {
                    AdbWire.A_OKAY -> if (remoteId == 0) opened.offer(m) else okToWrite.release()
                    AdbWire.A_WRTE -> {
                        send(AdbWire.Message(AdbWire.A_OKAY, localId, m.arg0))
                        onData?.invoke(m.data)
                    }
                    AdbWire.A_CLSE -> { if (remoteId == 0) opened.offer(m); break }
                    else -> { /* CNXN repeats, unknown: ignore */ }
                }
            }
        } catch (_: Exception) { /* socket closed */ }
        close()
    }

    fun close() {
        if (closed) return
        closed = true
        try { if (remoteId != 0) send(AdbWire.Message(AdbWire.A_CLSE, localId, remoteId)) } catch (_: Exception) { }
        try { raw.close() } catch (_: Exception) { }
        okToWrite.release()
        onClose?.invoke()
    }

    companion object {
        /** CNXN, then STLS (Wireless debugging is always TLS), then the device's CNXN over TLS. */
        fun connect(kp: KeyPair, port: Int): AdbConnection {
            val raw = Socket()
            try {
                raw.connect(InetSocketAddress(AdbTls.LOOPBACK, port), 5000)
                raw.soTimeout = 10000
                raw.tcpNoDelay = true
                var input: InputStream = raw.getInputStream()
                var out: OutputStream = raw.getOutputStream()
                out.write(AdbWire.encode(AdbWire.Message(AdbWire.A_CNXN, AdbWire.A_VERSION, AdbWire.MAX_PAYLOAD, "host::\u0000".toByteArray())))
                out.flush()
                var m = AdbWire.read(input)
                if (m.command == AdbWire.A_STLS) {
                    out.write(AdbWire.encode(AdbWire.Message(AdbWire.A_STLS, AdbWire.A_STLS_VERSION, 0)))
                    out.flush()
                    val ssl = try { AdbTls.wrap(AdbTls.context(kp), raw, port) } catch (e: Exception) {
                        throw AdbException("The phone did not accept this app's key. Pair again with a new pairing code.", e)
                    }
                    input = ssl.inputStream
                    out = ssl.outputStream
                    m = try { AdbWire.read(input) } catch (e: Exception) {
                        throw AdbException("The phone did not accept this app's key. Pair again with a new pairing code.", e)
                    }
                }
                if (m.command == AdbWire.A_AUTH) throw AdbException("This port uses the older USB-style authorisation, which the app does not support. Use the Wireless debugging port.")
                if (m.command != AdbWire.A_CNXN) throw AdbException("Unexpected adb reply ${AdbWire.name(m.command)}.")
                raw.soTimeout = 0
                val maxData = m.arg1.coerceIn(4096, AdbWire.MAX_PAYLOAD)
                return AdbConnection(raw, input, out, maxData)
            } catch (e: java.net.ConnectException) {
                try { raw.close() } catch (_: Exception) { }
                throw AdbException("Nothing is listening on port $port. Is Wireless debugging on? Its port changes every time it is switched on.", e)
            } catch (e: Exception) {
                try { raw.close() } catch (_: Exception) { }
                throw if (e is AdbException) e else AdbException("Could not connect to Wireless debugging: ${e.message}", e)
            }
        }
    }
}
