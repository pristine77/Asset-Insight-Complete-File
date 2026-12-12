package expo.modules.auctioncamera.ui.base

import android.content.Context
import android.content.res.Configuration
import android.os.Build
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.annotation.ColorInt
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat

/**
 * Base Activity that gives every subclass two permanent fixes:
 *
 * 1. FONT SIZE LOCK
 *    The user's "Font size" accessibility setting is ignored.
 *    Text never overflows containers regardless of system font scale.
 *
 * 2. CORRECT LANDSCAPE LAYOUT ON ROTATION
 *    res/layout-land/ is correctly selected after rotation.
 */
abstract class BaseActivity : AppCompatActivity() {

    override fun applyOverrideConfiguration(overrideConfig: Configuration) {
        overrideConfig.fontScale = 1.0f
        super.applyOverrideConfiguration(overrideConfig)
    }

    override fun attachBaseContext(base: Context) {
        val config = Configuration(base.resources.configuration).apply {
            fontScale = 1.0f
        }
        super.attachBaseContext(base.createConfigurationContext(config))
    }

    /**
     * Draws the screen behind the status and navigation bars, coloured [scrim].
     *
     * Google Play flags direct calls to the Window bar-colour and cutout-mode
     * APIs that Android 15 deprecated (2026-12-12). androidx applies the colour
     * only where Android still honours it (Android 14 and older; newer versions
     * always draw edge-to-edge with transparent bars) and sets the cutout mode.
     * The bar icon colours and navigation-bar contrast stay as they were, so
     * the camera looks the same as before.
     */
    protected fun drawBehindSystemBars(@ColorInt scrim: Int) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        val lightStatusIcons = controller.isAppearanceLightStatusBars
        val lightNavigationIcons = controller.isAppearanceLightNavigationBars
        val statusContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isStatusBarContrastEnforced
        val navigationContrast = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && window.isNavigationBarContrastEnforced

        enableEdgeToEdge(SystemBarStyle.dark(scrim), SystemBarStyle.dark(scrim))

        controller.isAppearanceLightStatusBars = lightStatusIcons
        controller.isAppearanceLightNavigationBars = lightNavigationIcons
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isStatusBarContrastEnforced = statusContrast
            window.isNavigationBarContrastEnforced = navigationContrast
        }
    }
}
