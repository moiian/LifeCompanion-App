package io.droyagent.app.nativeui.life.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Tabler Icons v3.34.1, MIT. Selected source paths with local pastel disks.
// Full license is bundled in res/raw/life_tabler_notice.txt.
internal data class LifeGlyph(val key:String,val group:String,val zh:String,val en:String,val color:Long,val data:List<String>)
internal val lifeBaseGlyphs = listOf(
    LifeGlyph("task", "general", "清单", "Checklist", 0xFFF2CFA1, listOf("M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2", "M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z", "M9 12l.01 0", "M13 12l2 0", "M9 16l.01 0", "M13 16l2 0")), // clipboard-list.svg 0d7f5ed7a2a6fc58f6f829a8d49ad73e38737144
    LifeGlyph("reward", "general", "礼物", "Gift", 0xFFF2CFA1, listOf("M3 8m0 1a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v2a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1z", "M12 8l0 13", "M19 12v7a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-7", "M7.5 8a2.5 2.5 0 0 1 0 -5a4.8 8 0 0 1 4.5 5a4.8 8 0 0 1 4.5 -5a2.5 2.5 0 0 1 0 5")), // gift.svg 790e2d5011b5b754d1f56c6840884f2681e7639c
    LifeGlyph("water", "health", "喝水", "Water", 0xFFBEE1E2, listOf("M7.502 19.423c2.602 2.105 6.395 2.105 8.996 0c2.602 -2.105 3.262 -5.708 1.566 -8.546l-4.89 -7.26c-.42 -.625 -1.287 -.803 -1.936 -.397a1.376 1.376 0 0 0 -.41 .397l-4.893 7.26c-1.695 2.838 -1.035 6.441 1.567 8.546z")), // droplet.svg 49e3bef1c4e31df9c8b17b39abfb249b2c7702dc
    LifeGlyph("book", "study", "阅读", "Reading", 0xFFDBD4EC, listOf("M3 19a9 9 0 0 1 9 0a9 9 0 0 1 9 0", "M3 6a9 9 0 0 1 9 0a9 9 0 0 1 9 0", "M3 6l0 13", "M12 6l0 13", "M21 6l0 13")), // book.svg 8fc6fc37d0d6261b4865472cbd4db25cd765cdc9
    LifeGlyph("trophy", "feedback", "奖杯", "Trophy", 0xFFF5DF99, listOf("M8 21l8 0", "M12 17l0 4", "M7 4l10 0", "M17 4v8a5 5 0 0 1 -10 0v-8", "M5 9m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0", "M19 9m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0")), // trophy.svg 8d75f321904b1678f55bbdecf2a5901b2b591aa6
    LifeGlyph("coins", "feedback", "金币", "Coins", 0xFFF5DF99, listOf("M9 14c0 1.657 2.686 3 6 3s6 -1.343 6 -3s-2.686 -3 -6 -3s-6 1.343 -6 3z", "M9 14v4c0 1.656 2.686 3 6 3s6 -1.344 6 -3v-4", "M3 6c0 1.072 1.144 2.062 3 2.598s4.144 .536 6 0c1.856 -.536 3 -1.526 3 -2.598c0 -1.072 -1.144 -2.062 -3 -2.598s-4.144 -.536 -6 0c-1.856 .536 -3 1.526 -3 2.598z", "M3 6v10c0 .888 .772 1.45 2 2", "M3 11c0 .888 .772 1.45 2 2")), // coins.svg 27cf49fbb49b53658f8ece8efe4f27dce2653315
    LifeGlyph("tooth", "health", "牙齿", "Dental", 0xFFBEE1E2, listOf("M12 5.5c-1.074 -.586 -2.583 -1.5 -4 -1.5c-2.1 0 -4 1.247 -4 5c0 4.899 1.056 8.41 2.671 10.537c.573 .756 1.97 .521 2.567 -.236c.398 -.505 .819 -1.439 1.262 -2.801c.292 -.771 .892 -1.504 1.5 -1.5c.602 0 1.21 .737 1.5 1.5c.443 1.362 .864 2.295 1.262 2.8c.597 .759 2 .993 2.567 .237c1.615 -2.127 2.671 -5.637 2.671 -10.537c0 -3.74 -1.908 -5 -4 -5c-1.423 0 -2.92 .911 -4 1.5z", "M12 5.5l3 1.5")), // dental.svg fc1d78e8cc3ac577e8208f91387e027778af9313
    LifeGlyph("eye", "health", "眼睛", "Eye", 0xFFBEE1E2, listOf("M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0", "M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6")), // eye.svg f4b1f739cb6733a515524c0af104b9a93aba637d
    LifeGlyph("weight", "sports", "力量", "Weights", 0xFFBFE0C0, listOf("M2 12h1", "M6 8h-2a1 1 0 0 0 -1 1v6a1 1 0 0 0 1 1h2", "M6 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1z", "M9 12h6", "M15 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1z", "M18 8h2a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-2", "M22 12h-1")), // barbell.svg 7064033219cbea9998324ba2a5c3d5d96e10211e
    LifeGlyph("run", "sports", "跑步", "Running", 0xFFBFE0C0, listOf("M13 4m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", "M4 17l5 1l.75 -1.5", "M15 21l0 -4l-4 -3l1 -6", "M7 12l0 -3l5 -1l3 3l3 1")), // run.svg 0336f78ac333df1e9749f66d08cd167f5d47249f
    LifeGlyph("game", "life", "游戏", "Game", 0xFFF1D4C9, listOf("M12 5h3.5a5 5 0 0 1 0 10h-5.5l-4.015 4.227a2.3 2.3 0 0 1 -3.923 -2.035l1.634 -8.173a5 5 0 0 1 4.904 -4.019h3.4z", "M14 15l4.07 4.284a2.3 2.3 0 0 0 3.925 -2.023l-1.6 -8.232", "M8 9v2", "M7 10h2", "M14 10h2")), // device-gamepad-2.svg 3e14eb9fa1cc7e53288410f646f4a40b389bfc7c
    LifeGlyph("movie", "life", "电影", "Movie", 0xFFF1D4C9, listOf("M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z", "M8 4l0 16", "M16 4l0 16", "M4 8l4 0", "M4 16l4 0", "M4 12l16 0", "M16 8l4 0", "M16 16l4 0")), // movie.svg 6e81b1cc9a89e0b5c14d692202531f4550910969
)
internal val lifeGlyphs get() = lifeBaseGlyphs + lifeExtraGlyphs
@Composable
internal fun LifeArtwork(key:String, size:Dp=36.dp, modifier:Modifier=Modifier) {
    val entry = lifeGlyphs.firstOrNull { it.key == key } ?: lifeBaseGlyphs.first()
    val paths = remember(entry) { entry.data.map { PathParser().parsePathString(it).toPath() } }
    Canvas(modifier.size(size)) {
        val w=this.size.width
        val h=this.size.height
        val factor=this.size.minDimension/30f
        drawCircle(Color(entry.color),radius=this.size.minDimension/2f)
        withTransform({
            translate((w-24f*factor)/2f,(h-24f*factor)/2f)
            scale(factor,factor,pivot=Offset.Zero)
        }) {
            paths.forEach { drawPath(it, Color(0xFF35494A),style=Stroke(width=1.65f,cap=StrokeCap.Round,join=StrokeJoin.Round)) }
        }
    }
}
