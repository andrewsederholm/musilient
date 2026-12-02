package com.musilient.android.features.detail

import androidx.compose.runtime.Composable

// Entry points named like the iOS screens (ios/Musilient/Features/Detail).

/** Album page; `highlightTrack` lights and centres that song (a song link). */
@Composable
fun AlbumView(id: String, highlightTrack: String? = null) = DetailAlbumPage(id, highlightTrack)

/** Artist page. */
@Composable
fun ArtistView(id: String) = DetailArtistPage(id)
