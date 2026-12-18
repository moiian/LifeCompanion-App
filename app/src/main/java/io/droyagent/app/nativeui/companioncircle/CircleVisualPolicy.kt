package io.droyagent.app.nativeui.companioncircle

internal enum class CircleTimeBucket { NOW, MINUTES, HOURS, DAYS, DATE }
internal data class CircleElapsed(val bucket: CircleTimeBucket, val count: Int = 0)

internal fun circleElapsed(postMillis: Long, nowMillis: Long): CircleElapsed {
    if (postMillis >= nowMillis) return CircleElapsed(CircleTimeBucket.NOW)
    val minutes = ((nowMillis - postMillis).takeIf { it >= 0 } ?: Long.MAX_VALUE) / 60_000
    return when {
        minutes < 1 -> CircleElapsed(CircleTimeBucket.NOW)
        minutes < 60 -> CircleElapsed(CircleTimeBucket.MINUTES, minutes.toInt())
        minutes < 1440 -> CircleElapsed(CircleTimeBucket.HOURS, (minutes / 60).toInt())
        minutes < 10_080 -> CircleElapsed(CircleTimeBucket.DAYS, (minutes / 1440).toInt())
        else -> CircleElapsed(CircleTimeBucket.DATE)
    }
}

internal fun circlePhotoColumns(count: Int): Int = when (count.coerceIn(0, 9)) {
    0 -> 0
    1 -> 1
    2, 4 -> 2
    else -> 3
}

internal fun String.takeCircleCodePoints(limit: Int): String {
    require(limit >= 0)
    if (length <= limit || codePointCount(0, length) <= limit) return this
    return substring(0, offsetByCodePoints(0, limit))
}
