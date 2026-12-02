package com.musilient.android.app

import android.app.Application
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.musilient.android.features.widget.WidgetUpdater
import kotlinx.coroutines.MainScope

class MusilientApplication : Application() {
    lateinit var model: AppModel
        private set

    override fun onCreate() {
        super.onCreate()
        model = AppModel.create(this, MainScope())
        // Home screen widgets follow the player and Home's shortcuts for the whole process.
        WidgetUpdater.start(this, model)
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = model.foreground()
            override fun onStop(owner: LifecycleOwner) = model.background()
        })
    }
}
