package dev.fortissimo.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.fortissimo.app.ui.FortissimoApp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppNavigationTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun homeOffersHostJoinAndDeviceCheck() {
        compose.setContent { FortissimoApp() }
        compose.onNodeWithText("FORTISSIMO").assertIsDisplayed()
        compose.onNodeWithText("Host a party").assertIsDisplayed()
        compose.onNodeWithText("Join a party").assertIsDisplayed()
        compose.onNodeWithText("Check this device").assertIsDisplayed()
    }

    @Test
    fun navigatesToEachScreenAndBack() {
        compose.setContent { FortissimoApp() }
        for ((button, heading) in listOf(
            "Host a party" to "Host a party",
            "Join a party" to "Join a party",
            "Check this device" to "Device check",
        )) {
            compose.onNodeWithText(button).performClick()
            compose.onNodeWithText(heading).assertIsDisplayed()
            compose.onNodeWithText("← Back").performClick()
            compose.onNodeWithText("Every device in the room, one sound system.").assertIsDisplayed()
        }
    }
}
