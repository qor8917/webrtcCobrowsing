package app.cobrowse.cobrowse_app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager

/**
 * What the other side draws on the shared screen, over whatever app is open: a ring for a click, a highlighter for a drag, as
 * on the pages (web/marks.js). The window is there only while there is something to see, and lets every touch through.
 */
class MarkOverlay(private val context: Context) {
    private class Mark(val ring: Boolean) {
        val points = ArrayList<Pair<Float, Float>>()
        val born = SystemClock.uptimeMillis()
        var heard = born
    }

    private val windows = context.getSystemService(WindowManager::class.java)
    private val marks = LinkedHashMap<Int, Mark>()
    private var view: View? = null

    /** [points]: 0-1 of the whole screen. */
    fun draw(id: Int, phase: String, points: List<List<Number>>) {
        if (!Settings.canDrawOverlays(context)) return
        if (phase == "start") marks.remove(id)
        if (marks[id] == null && points.isEmpty()) return
        val mark = marks.getOrPut(id) { Mark(phase == "start" && points.size == 1) }
        points.mapTo(mark.points) { (x, y) -> x.toFloat() to y.toFloat() }
        mark.heard = SystemClock.uptimeMillis()
        if (view == null) show()
        view?.invalidate()
    }

    fun clear() {
        marks.clear()
        view?.let { runCatching { windows.removeViewImmediate(it) } }
        view = null
    }

    private fun show() {
        val size = DisplayMetrics()
        @Suppress("DEPRECATION")
        context.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(size)
        @Suppress("DEPRECATION")
        val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_PHONE
        val params = WindowManager.LayoutParams(
            size.widthPixels, size.heightPixels, type,
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            alpha = 0.8f // from Android 12 on, touches do not get through anything denser
            if (Build.VERSION.SDK_INT >= 30) {
                fitInsetsTypes = 0
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            } else if (Build.VERSION.SDK_INT >= 28) {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        val made = Marks()
        windows.addView(made, params)
        view = made
    }

    private inner class Marks : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val path = Path()

        override fun onDraw(canvas: Canvas) {
            val now = SystemClock.uptimeMillis()
            marks.values.removeAll { now - it.heard > STAY + FADE }
            if (marks.isEmpty()) {
                post { if (marks.isEmpty()) clear() } // not in the middle of drawing it
                return
            }
            val unit = width / if (width < height) 412f else 1280f // as web/tools.js
            for (m in marks.values) {
                val seen = 1 - ((now - m.heard - STAY).toFloat() / FADE).coerceIn(0f, 1f)
                if (m.ring) ring(canvas, m, unit, seen, now) else line(canvas, m, unit, seen)
            }
            postInvalidateOnAnimation()
        }

        private fun line(canvas: Canvas, m: Mark, unit: Float, seen: Float) {
            path.rewind()
            m.points.forEachIndexed { i, (x, y) -> if (i == 0) path.moveTo(x * width, y * height) else path.lineTo(x * width, y * height) }
            canvas.drawPath(path, paint.with(Color.rgb(255, 214, 0), 160 * seen, 22 * unit))
        }

        private fun ring(canvas: Canvas, m: Mark, unit: Float, seen: Float, now: Long) {
            val (x, y) = m.points[0]
            val beat = (now - m.born) / 500f
            val size = if (beat < 3) 1.6f - .6f * (beat % 1) else 1f
            val r = 23.5f * unit * size
            canvas.drawCircle(x * width, y * height, r, paint.with(Color.WHITE, 255 * seen, 9 * unit * size))
            canvas.drawCircle(x * width, y * height, r, paint.with(Color.rgb(244, 81, 30), 255 * seen, 5 * unit * size))
        }

        private fun Paint.with(color: Int, alpha: Float, stroke: Float) = apply {
            this.color = color
            this.alpha = alpha.toInt()
            strokeWidth = stroke
        }
    }

    private companion object {
        const val STAY = 2000L
        const val FADE = 400L
    }
}
