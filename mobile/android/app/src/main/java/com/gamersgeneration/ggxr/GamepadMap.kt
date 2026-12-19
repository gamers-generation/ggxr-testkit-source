// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

/**
 * Pure mapping of Android gamepad input to the W3C "standard" Gamepad layout that the web core's input layer
 * (core/runner/gamepad.ts) expects: buttons 0 A/south, 1 B/east, 2 X/west, 3 Y/north, 4 L1, 5 R1, 6 L2, 7 R2, 8 Select,
 * 9 Start, 10 L3, 11 R3, 12-15 D-pad up/down/left/right, 16 Mode; axes 0/1 left stick, 2/3 right stick.
 * No android.* classes are used (only the numeric values of the constants), so JVM unit tests can run it.
 */
object GamepadMap {
    const val BUTTONS = 17
    const val AXES = 4

    // android.view.KeyEvent keycodes
    private const val KEYCODE_DPAD_UP = 19
    private const val KEYCODE_DPAD_DOWN = 20
    private const val KEYCODE_DPAD_LEFT = 21
    private const val KEYCODE_DPAD_RIGHT = 22
    private const val KEYCODE_BUTTON_A = 96
    private const val KEYCODE_BUTTON_B = 97
    private const val KEYCODE_BUTTON_X = 99
    private const val KEYCODE_BUTTON_Y = 100
    private const val KEYCODE_BUTTON_L1 = 102
    private const val KEYCODE_BUTTON_R1 = 103
    private const val KEYCODE_BUTTON_L2 = 104
    private const val KEYCODE_BUTTON_R2 = 105
    private const val KEYCODE_BUTTON_THUMBL = 106
    private const val KEYCODE_BUTTON_THUMBR = 107
    private const val KEYCODE_BUTTON_START = 108
    private const val KEYCODE_BUTTON_SELECT = 109
    private const val KEYCODE_BUTTON_MODE = 110

    // android.view.InputDevice source bits
    private const val SOURCE_CLASS_BUTTON = 0x00000001
    private const val SOURCE_CLASS_JOYSTICK = 0x00000010
    private const val SOURCE_DPAD = 0x00000200 or SOURCE_CLASS_BUTTON
    private const val SOURCE_GAMEPAD = 0x00000400 or SOURCE_CLASS_BUTTON
    private const val SOURCE_JOYSTICK = 0x01000000 or SOURCE_CLASS_JOYSTICK

    /** Standard button index for a keycode, or -1 when the key is not a gamepad button. Back, Home and the like are never mapped. */
    fun buttonIndex(keyCode: Int): Int = when (keyCode) {
        KEYCODE_BUTTON_A -> 0
        KEYCODE_BUTTON_B -> 1
        KEYCODE_BUTTON_X -> 2
        KEYCODE_BUTTON_Y -> 3
        KEYCODE_BUTTON_L1 -> 4
        KEYCODE_BUTTON_R1 -> 5
        KEYCODE_BUTTON_L2 -> 6
        KEYCODE_BUTTON_R2 -> 7
        KEYCODE_BUTTON_SELECT -> 8
        KEYCODE_BUTTON_START -> 9
        KEYCODE_BUTTON_THUMBL -> 10
        KEYCODE_BUTTON_THUMBR -> 11
        KEYCODE_DPAD_UP -> 12
        KEYCODE_DPAD_DOWN -> 13
        KEYCODE_DPAD_LEFT -> 14
        KEYCODE_DPAD_RIGHT -> 15
        KEYCODE_BUTTON_MODE -> 16
        else -> -1
    }

    /**
     * Is this a key event from a gamepad / joystick / D-pad? A full (alphabetic) hardware keyboard also reports SOURCE_DPAD
     * for its arrow keys (source KEYBOARD | DPAD), so a D-pad-only source counts only when the device is not such a keyboard:
     * keyboard arrows keep reaching the WebView. alphabeticKeyboard = InputDevice.keyboardType == KEYBOARD_TYPE_ALPHABETIC.
     */
    fun isPadSource(source: Int, alphabeticKeyboard: Boolean = false): Boolean =
        (source and SOURCE_GAMEPAD) == SOURCE_GAMEPAD || (source and SOURCE_JOYSTICK) == SOURCE_JOYSTICK ||
            ((source and SOURCE_DPAD) == SOURCE_DPAD && !alphabeticKeyboard)

    /** Is this a motion event from a joystick (sticks, triggers, hat)? */
    fun isJoystickSource(source: Int): Boolean = (source and SOURCE_JOYSTICK) == SOURCE_JOYSTICK

    const val TRIGGER_THRESHOLD = 0.5f
    fun triggerDown(v: Float): Boolean = v > TRIGGER_THRESHOLD

    /** Raw axis values of one MotionEvent (0 when the device has no such axis). */
    class Axes(
        val x: Float = 0f, val y: Float = 0f,
        val z: Float = 0f, val rz: Float = 0f,
        val rx: Float = 0f, val ry: Float = 0f,
        val lTrigger: Float = 0f, val rTrigger: Float = 0f,
        val brake: Float = 0f, val gas: Float = 0f,
        val hatX: Float = 0f, val hatY: Float = 0f,
    )

    private fun clamp1(v: Float): Float = if (v.isNaN()) 0f else if (v > 1f) 1f else if (v < -1f) -1f else v
    /** Two decimals: noise below the resolution does not produce messages. */
    private fun q(v: Float): Float = Math.round(clamp1(v) * 100f) / 100f

    /** Right stick: Z/RZ (Xbox, DualSense, most pads); RX/RY only when the device has no Z/RZ (hasZ = false). */
    fun rightStick(a: Axes, hasZ: Boolean): Pair<Float, Float> = if (hasZ) Pair(a.z, a.rz) else Pair(a.rx, a.ry)

    /** Trigger value: LTRIGGER or BRAKE, whichever is pushed further (a pad reports one of them). */
    fun leftTrigger(a: Axes): Float = maxOf(a.lTrigger, a.brake)
    fun rightTrigger(a: Axes): Float = maxOf(a.rTrigger, a.gas)

    /** State of one device. Keys, hat and triggers are kept apart and merged into the standard button array. */
    class PadState(val deviceId: Int, var name: String, val hasZ: Boolean = true) {
        private val keys = BooleanArray(BUTTONS)
        private var hatX = 0
        private var hatY = 0
        private var lt = false
        private var rt = false
        private val axes = FloatArray(AXES)

        /** Apply a key event; returns true when the merged state changed. */
        fun key(keyCode: Int, down: Boolean): Boolean {
            val i = buttonIndex(keyCode)
            if (i < 0 || keys[i] == down) return false
            val before = buttons().contentToString()
            keys[i] = down
            return buttons().contentToString() != before
        }

        /** Apply a motion event; returns true when the merged state changed. */
        fun motion(a: Axes): Boolean {
            val before = snapshotKey()
            axes[0] = q(a.x)
            axes[1] = q(a.y)
            val r = rightStick(a, hasZ)
            axes[2] = q(r.first)
            axes[3] = q(r.second)
            hatX = if (a.hatX > 0.5f) 1 else if (a.hatX < -0.5f) -1 else 0
            hatY = if (a.hatY > 0.5f) 1 else if (a.hatY < -0.5f) -1 else 0
            lt = triggerDown(leftTrigger(a))
            rt = triggerDown(rightTrigger(a))
            return snapshotKey() != before
        }

        /** Merged buttons: keys OR hat (D-pad) OR analog triggers (L2 / R2). */
        fun buttons(): BooleanArray {
            val b = keys.copyOf()
            if (hatY < 0) b[12] = true
            if (hatY > 0) b[13] = true
            if (hatX < 0) b[14] = true
            if (hatX > 0) b[15] = true
            if (lt) b[6] = true
            if (rt) b[7] = true
            return b
        }

        fun axes(): FloatArray = axes.copyOf()
        private fun snapshotKey(): String = buttons().contentToString() + axes.contentToString()

        /** Release everything (device removed or window lost focus). */
        fun clear(): Boolean {
            val before = snapshotKey()
            keys.fill(false); hatX = 0; hatY = 0; lt = false; rt = false; axes.fill(0f)
            return snapshotKey() != before
        }

        /** One JSON object for window.__ggxrNativePad. */
        fun toJson(connected: Boolean = true): String = padJson(deviceId, name, connected, buttons(), axes())
    }

    /** JSON string literal that is also a valid JavaScript literal. */
    fun jsonString(s: String): String {
        val sb = StringBuilder("\"")
        for (c in s.take(120)) {
            when {
                c == '"' -> sb.append("\\\"")
                c == '\\' -> sb.append("\\\\")
                c == '\n' -> sb.append("\\n")
                c == '\r' -> sb.append("\\r")
                c == '\t' -> sb.append("\\t")
                c < ' ' || c == '\u2028' || c == '\u2029' -> sb.append(String.format("\\u%04x", c.code))
                else -> sb.append(c)
            }
        }
        return sb.append('"').toString()
    }

    fun padJson(id: Int, name: String, connected: Boolean, buttons: BooleanArray, axes: FloatArray): String {
        val b = buttons.joinToString(",") { if (it) "1" else "0" }
        val a = axes.joinToString(",") { String.format(java.util.Locale.ROOT, "%.2f", it) }
        return "{\"id\":$id,\"name\":${jsonString(name)},\"connected\":$connected,\"buttons\":[$b],\"axes\":[$a]}"
    }

    /** Name sent to JS: the device name plus vendor / product in the id format the web layout detection reads (057e = Nintendo, 054c = Sony). */
    fun deviceLabel(name: String?, vendorId: Int, productId: Int): String {
        val n = (name ?: "Gamepad").trim().ifEmpty { "Gamepad" }
        return if (vendorId != 0) "$n (Vendor: ${String.format("%04x", vendorId)} Product: ${String.format("%04x", productId)})" else n
    }
}
