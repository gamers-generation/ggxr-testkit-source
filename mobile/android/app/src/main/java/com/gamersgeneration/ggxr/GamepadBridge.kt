// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Context
import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.webkit.WebView

/**
 * Forwards gamepad KeyEvent / MotionEvent (built-in handheld controls, USB and Bluetooth pads) to the web core as a
 * standard-mapping snapshot: window.__ggxrNativePad({id, name, connected, buttons[17], axes[4]}) (mobile/src/nativepad.ts).
 * Many handhelds and some Android versions never expose these pads through the WebView's Gamepad API, so this path is the
 * reliable one; the JS side dedupes a pad that shows up in both. Handled events are consumed, so the WebView does not also
 * move focus or act on them. Only gamepad / joystick / D-pad sources count: a hardware keyboard's arrows pass through.
 *
 * Several windows may feed one bridge (the phone's Activity and the external display's Presentation); the target is
 * always the phone's WebView, where the launcher and control panel live.
 */
class GamepadBridge(private val target: () -> WebView?) : InputManager.InputDeviceListener {
    private val main = Handler(Looper.getMainLooper())
    private val states = HashMap<Int, GamepadMap.PadState>()
    private val dirty = LinkedHashSet<Int>()
    private var scheduled = false
    private var im: InputManager? = null

    fun attach(context: Context) {
        val m = context.getSystemService(Context.INPUT_SERVICE) as? InputManager ?: return
        im = m
        m.registerInputDeviceListener(this, main)
        for (id in InputDevice.getDeviceIds()) addIfPad(id)
    }

    fun detach() {
        im?.unregisterInputDeviceListener(this)
        im = null
        main.removeCallbacksAndMessages(null)
        scheduled = false
        dirty.clear()
        states.clear()
    }

    private fun isPad(d: InputDevice?): Boolean {
        if (d == null || d.isVirtual) return false
        val s = d.sources
        return GamepadMap.isJoystickSource(s) || (s and 0x401) == 0x401
    }

    private fun stateFor(deviceId: Int, create: Boolean = true): GamepadMap.PadState? {
        states[deviceId]?.let { return it }
        if (!create) return null
        val d = InputDevice.getDevice(deviceId)
        val hasZ = d?.getMotionRange(MotionEvent.AXIS_Z, InputDevice.SOURCE_JOYSTICK) != null
        val st = GamepadMap.PadState(deviceId, GamepadMap.deviceLabel(d?.name, d?.vendorId ?: 0, d?.productId ?: 0), hasZ)
        states[deviceId] = st
        send(st.toJson())
        return st
    }

    private fun addIfPad(id: Int) { if (isPad(InputDevice.getDevice(id))) stateFor(id) }

    /** Returns true when the event was a gamepad button and is consumed. */
    fun onKey(e: KeyEvent): Boolean {
        if (e.deviceId < 0) return false
        val alpha = e.device?.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC
        if (!GamepadMap.isPadSource(e.source, alpha)) return false
        if (GamepadMap.buttonIndex(e.keyCode) < 0) return false
        val st = stateFor(e.deviceId) ?: return false
        if (e.action == KeyEvent.ACTION_DOWN && e.repeatCount > 0) return true
        if (e.action == KeyEvent.ACTION_DOWN || e.action == KeyEvent.ACTION_UP) {
            // Buttons go out at once (a down and an up coalesced into one message would lose the tap); axes are batched.
            if (st.key(e.keyCode, e.action == KeyEvent.ACTION_DOWN)) { dirty.remove(e.deviceId); send(st.toJson()) }
        }
        return true
    }

    /** Returns true when the event came from a joystick and is consumed. */
    fun onMotion(e: MotionEvent): Boolean {
        if (!GamepadMap.isJoystickSource(e.source) || e.action != MotionEvent.ACTION_MOVE || e.deviceId < 0) return false
        val st = stateFor(e.deviceId) ?: return false
        val a = GamepadMap.Axes(
            x = e.getAxisValue(MotionEvent.AXIS_X), y = e.getAxisValue(MotionEvent.AXIS_Y),
            z = e.getAxisValue(MotionEvent.AXIS_Z), rz = e.getAxisValue(MotionEvent.AXIS_RZ),
            rx = e.getAxisValue(MotionEvent.AXIS_RX), ry = e.getAxisValue(MotionEvent.AXIS_RY),
            lTrigger = e.getAxisValue(MotionEvent.AXIS_LTRIGGER), rTrigger = e.getAxisValue(MotionEvent.AXIS_RTRIGGER),
            brake = e.getAxisValue(MotionEvent.AXIS_BRAKE), gas = e.getAxisValue(MotionEvent.AXIS_GAS),
            hatX = e.getAxisValue(MotionEvent.AXIS_HAT_X), hatY = e.getAxisValue(MotionEvent.AXIS_HAT_Y),
        )
        if (st.motion(a)) markDirty(e.deviceId)
        return true
    }

    /** The page (re)loaded: its receiver starts empty, so send every known pad again (pads connected before start-up show at once). */
    fun resendAll() {
        for (id in InputDevice.getDeviceIds()) addIfPad(id)
        for (st in states.values) send(st.toJson())
    }

    /** Window lost focus: release everything so no button stays "held". */
    fun releaseAll() { for ((id, st) in states) if (st.clear()) markDirty(id) }

    private fun markDirty(id: Int) {
        dirty.add(id)
        if (!scheduled) { scheduled = true; main.postDelayed({ flush() }, 4) } // coalesce bursts of axis events
    }

    private fun flush() {
        scheduled = false
        val ids = dirty.toList()
        dirty.clear()
        for (id in ids) states[id]?.let { send(it.toJson()) }
    }

    private fun send(json: String) {
        target()?.evaluateJavascript("window.__ggxrNativePad&&window.__ggxrNativePad($json)", null)
    }

    override fun onInputDeviceAdded(deviceId: Int) { addIfPad(deviceId) }
    override fun onInputDeviceChanged(deviceId: Int) { addIfPad(deviceId) }
    override fun onInputDeviceRemoved(deviceId: Int) {
        val st = states.remove(deviceId) ?: return
        dirty.remove(deviceId)
        send(st.toJson(connected = false))
    }
}
