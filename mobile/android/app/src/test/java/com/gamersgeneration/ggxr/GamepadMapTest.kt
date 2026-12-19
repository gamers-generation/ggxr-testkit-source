// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GamepadMapTest {
    @Test fun keycodesMapToStandardIndices() {
        // KEYCODE_BUTTON_A..: A 96, B 97, X 99, Y 100, L1 102, R1 103, L2 104, R2 105, THUMBL 106, THUMBR 107, START 108, SELECT 109, MODE 110
        val table = mapOf(96 to 0, 97 to 1, 99 to 2, 100 to 3, 102 to 4, 103 to 5, 104 to 6, 105 to 7, 109 to 8, 108 to 9, 106 to 10, 107 to 11,
            19 to 12, 20 to 13, 21 to 14, 22 to 15, 110 to 16)
        for ((k, i) in table) assertEquals("keycode $k", i, GamepadMap.buttonIndex(k))
    }

    @Test fun otherKeysAreNeverMapped() {
        // BACK 4, HOME 3, VOLUME_UP 24, ENTER 66, DPAD_CENTER 23, BUTTON_C 98, BUTTON_Z 101, letters
        for (k in intArrayOf(4, 3, 24, 66, 23, 98, 101, 29, 0, -1, 111)) assertEquals("keycode $k", -1, GamepadMap.buttonIndex(k))
    }

    @Test fun sources() {
        assertTrue(GamepadMap.isPadSource(0x00000401))      // SOURCE_GAMEPAD
        assertTrue(GamepadMap.isPadSource(0x01000010))      // SOURCE_JOYSTICK
        assertTrue(GamepadMap.isPadSource(0x00000201))      // SOURCE_DPAD
        assertTrue(GamepadMap.isPadSource(0x00000401 or 0x01000010))
        assertFalse(GamepadMap.isPadSource(0x00000101))     // SOURCE_KEYBOARD (hardware keyboard arrows pass through)
        // A full keyboard with arrow keys reports KEYBOARD | DPAD: its arrows still pass through
        assertFalse(GamepadMap.isPadSource(0x00000101 or 0x00000201, alphabeticKeyboard = true))
        assertTrue(GamepadMap.isPadSource(0x00000101 or 0x00000201, alphabeticKeyboard = false))  // remote / handheld D-pad
        // a built-in handheld pad is KEYBOARD | GAMEPAD | JOYSTICK (sometimes alphabetic): always a pad
        assertTrue(GamepadMap.isPadSource(0x00000101 or 0x00000401 or 0x01000010, alphabeticKeyboard = true))
        assertFalse(GamepadMap.isPadSource(0x00002002))     // SOURCE_TOUCHSCREEN
        assertTrue(GamepadMap.isJoystickSource(0x01000010))
        assertFalse(GamepadMap.isJoystickSource(0x00000401))
    }

    @Test fun keysSetAndReleaseButtons() {
        val s = GamepadMap.PadState(7, "Pad")
        assertTrue(s.key(96, true))
        assertFalse("repeat of the same state is not a change", s.key(96, true))
        assertTrue(s.buttons()[0])
        assertTrue(s.key(96, false))
        assertFalse(s.buttons()[0])
        assertFalse("unmapped key", s.key(4, true))
    }

    @Test fun hatDrivesTheDpad() {
        val s = GamepadMap.PadState(1, "Pad")
        assertTrue(s.motion(GamepadMap.Axes(hatX = -1f, hatY = -1f)))
        val b = s.buttons()
        assertTrue(b[12]); assertTrue(b[14]); assertFalse(b[13]); assertFalse(b[15])
        s.motion(GamepadMap.Axes(hatX = 1f, hatY = 1f))
        val c = s.buttons()
        assertTrue(c[13]); assertTrue(c[15]); assertFalse(c[12]); assertFalse(c[14])
        s.motion(GamepadMap.Axes())
        assertFalse(s.buttons()[13])
    }

    @Test fun hatAndDpadKeysMerge() {
        val s = GamepadMap.PadState(1, "Pad")
        s.key(19, true)                                   // DPAD_UP key
        s.motion(GamepadMap.Axes(hatY = -1f))             // the same press as a hat
        s.motion(GamepadMap.Axes())                       // hat released while the key is still down
        assertTrue(s.buttons()[12])
        s.key(19, false)
        assertFalse(s.buttons()[12])
    }

    @Test fun triggersBecomeL2R2OnceBeyondHalf() {
        val s = GamepadMap.PadState(1, "Pad")
        s.motion(GamepadMap.Axes(lTrigger = 0.4f, rTrigger = 0.6f))
        assertFalse(s.buttons()[6]); assertTrue(s.buttons()[7])
        s.motion(GamepadMap.Axes(brake = 0.9f, gas = 0f))  // BRAKE / GAS pads
        assertTrue(s.buttons()[6]); assertFalse(s.buttons()[7])
        // the digital key and the analog trigger agree
        s.key(105, true)
        assertTrue(s.buttons()[7])
    }

    @Test fun sticksUseZRzForTheRightStickUnlessThereAreNone() {
        val a = GamepadMap.Axes(x = 0.5f, y = -0.25f, z = 0.8f, rz = -0.6f, rx = 0.1f, ry = 0.2f)
        val s = GamepadMap.PadState(1, "Xbox", hasZ = true)
        s.motion(a)
        assertArrayEquals(floatArrayOf(0.5f, -0.25f, 0.8f, -0.6f), s.axes(), 0.001f)
        val t = GamepadMap.PadState(2, "Odd", hasZ = false)
        t.motion(a)
        assertArrayEquals(floatArrayOf(0.5f, -0.25f, 0.1f, 0.2f), t.axes(), 0.001f)
    }

    @Test fun axisNoiseBelowTwoDecimalsIsNotAChange() {
        val s = GamepadMap.PadState(1, "Pad")
        assertTrue(s.motion(GamepadMap.Axes(x = 0.5f)))
        assertFalse(s.motion(GamepadMap.Axes(x = 0.5004f)))
        assertTrue(s.motion(GamepadMap.Axes(x = 0.51f)))
        s.motion(GamepadMap.Axes(x = 3f, y = Float.NaN))
        assertEquals(1f, s.axes()[0], 0f)
        assertEquals(0f, s.axes()[1], 0f)
    }

    @Test fun clearReleasesEverything() {
        val s = GamepadMap.PadState(1, "Pad")
        s.key(96, true); s.motion(GamepadMap.Axes(x = 1f, hatX = 1f))
        assertTrue(s.clear())
        assertFalse(s.buttons().any { it })
        assertEquals(0f, s.axes()[0], 0f)
        assertFalse(s.clear())
    }

    @Test fun jsonIsAStandardSnapshotWithEscapedName() {
        val s = GamepadMap.PadState(3, "My \"pad\"\\\n\u2028")
        s.key(96, true)
        s.motion(GamepadMap.Axes(x = 0.5f, y = -1f))
        val j = s.toJson()
        assertTrue(j, j.startsWith("{\"id\":3,\"name\":\"My \\\"pad\\\"\\\\\\n\\u2028\",\"connected\":true,\"buttons\":[1,0,0,"))
        assertTrue(j, j.endsWith("],\"axes\":[0.50,-1.00,0.00,0.00]}"))
        assertEquals(17, j.substringAfter("\"buttons\":[").substringBefore("]").split(",").size)
        assertTrue(s.toJson(connected = false).contains("\"connected\":false"))
    }

    @Test fun deviceLabelCarriesVendorAndProductForLayoutDetection() {
        assertEquals("Pro Controller (Vendor: 057e Product: 2009)", GamepadMap.deviceLabel("Pro Controller", 0x057e, 0x2009))
        assertEquals("DualSense Wireless Controller (Vendor: 054c Product: 0ce6)", GamepadMap.deviceLabel(" DualSense Wireless Controller ", 0x054c, 0x0ce6))
        assertEquals("Odin Controller", GamepadMap.deviceLabel("Odin Controller", 0, 0))
        assertEquals("Gamepad", GamepadMap.deviceLabel(null, 0, 0))
    }
}
