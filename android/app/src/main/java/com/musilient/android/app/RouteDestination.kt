package com.musilient.android.app

import androidx.compose.runtime.Composable
import com.musilient.android.features.account.DownloadsView
import com.musilient.android.features.account.HistoryView
import com.musilient.android.features.account.ProfileView
import com.musilient.android.features.account.ScrobblingView
import com.musilient.android.features.account.SettingsView
import com.musilient.android.features.detail.AlbumView
import com.musilient.android.features.detail.ArtistView
import com.musilient.android.features.home.DailyMixView
import com.musilient.android.features.home.RadioView
import com.musilient.android.features.home.ReleaseRadarView
import com.musilient.android.features.home.SeeAllView
import com.musilient.android.features.home.TopMixView
import com.musilient.android.features.home.TopSongsView
import com.musilient.android.features.library.FolderView
import com.musilient.android.features.library.LikedSongsView
import com.musilient.android.features.library.PlaylistView
import com.musilient.android.features.search.GenreView
import com.musilient.android.features.search.MadeView
import com.musilient.android.features.search.SearchBrowsePage

/** Route -> screen. Exhaustive: a new Route does not compile until it has a screen. */
@Composable
fun RouteDestination(route: Route) {
    when (route) {
        is Route.Album -> AlbumView(route.id, route.highlightTrack)
        is Route.Artist -> ArtistView(route.id)
        is Route.Playlist -> PlaylistView(route.id)
        Route.LikedSongs -> LikedSongsView()
        is Route.DailyMix -> DailyMixView(route.artistId, route.number, route.seedName)
        is Route.TopSongs -> TopSongsView(route.year, route.colorIndex)
        is Route.TopMix -> TopMixView(route.genre, route.name)
        is Route.Radio -> RadioView(route.seedId, route.nameHint)
        is Route.Made -> MadeView(route.id, route.title)
        is Route.Genre -> GenreView(route.name)
        Route.Charts -> SearchBrowsePage(charts = true)
        is Route.Folder -> FolderView(route.id)
        Route.ReleaseRadar -> ReleaseRadarView()
        is Route.SeeAll -> SeeAllView(route.kind)
        Route.Profile -> ProfileView()
        Route.History -> HistoryView()
        Route.Downloads -> DownloadsView()
        Route.Settings -> SettingsView()
        Route.Scrobbling -> ScrobblingView()
    }
}
