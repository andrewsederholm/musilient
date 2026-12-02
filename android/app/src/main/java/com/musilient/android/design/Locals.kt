package com.musilient.android.design

import androidx.compose.runtime.staticCompositionLocalOf
import com.musilient.android.core.stores.Connectivity
import com.musilient.android.player.Player

/**
 * The player shared views act on (TrackRow's swipe to queue). Provided by [MusilientTheme];
 * null in previews and tests, which turns the swipe off.
 */
val LocalPlayer = staticCompositionLocalOf<Player?> { null }

/** App-wide offline state for shared views (TrackRow's offline rule). Null in previews. */
val LocalConnectivity = staticCompositionLocalOf<Connectivity?> { null }
