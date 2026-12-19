// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.adb

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.net.InetAddress
import java.net.NetworkInterface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Finds this phone's own Wireless debugging ports with mDNS (NsdManager, part of Android: no library, no permission
 * beyond INTERNET). adbd advertises "_adb-tls-pairing._tcp" while the pairing dialog is open and "_adb-tls-connect._tcp"
 * while Wireless debugging is on. Other phones on the same Wi-Fi advertise the same services, so only answers whose
 * address belongs to this phone count. Only the port is used; connections always go to 127.0.0.1.
 */
object AdbMdns {
    const val PAIRING = "_adb-tls-pairing._tcp"
    const val CONNECT = "_adb-tls-connect._tcp"

    /** The port of this phone's service of [type], or null after [timeoutMs]. Blocking: call off the main thread. */
    @Suppress("DEPRECATION")
    fun find(context: Context, type: String, timeoutMs: Long): Int? {
        val nsd = context.getSystemService(Context.NSD_SERVICE) as NsdManager
        val own = ownAddresses()
        val found = LinkedBlockingQueue<NsdServiceInfo>()
        val result = LinkedBlockingQueue<Int>()
        val started = CountDownLatch(1)
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) { started.countDown() }
            override fun onServiceFound(info: NsdServiceInfo) { found.offer(info) }
            override fun onServiceLost(info: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) { started.countDown() }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        try {
            nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) { return null }
        val deadline = System.currentTimeMillis() + timeoutMs
        try {
            while (System.currentTimeMillis() < deadline) {
                val info = found.poll(deadline - System.currentTimeMillis(), TimeUnit.MILLISECONDS) ?: break
                // resolveService allows one resolve at a time on older releases: resolve serially.
                val done = CountDownLatch(1)
                nsd.resolveService(info, object : NsdManager.ResolveListener {
                    override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { done.countDown() }
                    override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                        val host = serviceInfo.host
                        if (host != null && (host.isLoopbackAddress || own.contains(host)) && serviceInfo.port in 1..65535) result.offer(serviceInfo.port)
                        done.countDown()
                    }
                })
                done.await(3, TimeUnit.SECONDS)
                result.poll()?.let { return it }
            }
            return null
        } finally {
            try { nsd.stopServiceDiscovery(listener) } catch (_: Exception) { }
        }
    }

    private fun ownAddresses(): Set<InetAddress> = try {
        NetworkInterface.getNetworkInterfaces().toList().flatMap { it.inetAddresses.toList() }.toSet()
    } catch (_: Exception) { emptySet() }
}
