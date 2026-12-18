package io.droyagent.app.nativeui.companioncircle

internal enum class CircleSyncDirection { UPLOAD, RESTORE, UNCHANGED, CONFLICT, MISSING }

internal data class CircleSyncCheck(
    val repositoryId: Long,
    val localExists: Boolean,
    val remoteExists: Boolean,
    val direction: CircleSyncDirection,
    val remoteCounts: List<Int>?,
    val restoreChoice: String?,
) {
    val confirmable: Boolean get() = when (direction) {
        CircleSyncDirection.UPLOAD -> localExists && restoreChoice == null
        CircleSyncDirection.RESTORE -> !localExists && remoteExists &&
            restoreChoice?.matches(Regex("[0-9a-f]{64}")) == true
        else -> false
    }

    // No status or direction changes may be silently substituted for the one shown to the user.
    fun allows(fresh: CircleSyncCheck, repositoryId: Long): Boolean =
        confirmable && this.repositoryId == repositoryId && this == fresh
}
