import org.jetbrains.kotlin.gradle.dsl.JvmTarget

/**
 * 悬浮字幕独立模块。
 *
 * 这个模块不知道也不需要知道「资料哭」App 的任何事：它只提供一个系统级浮窗，
 * 通过 com.ziliaoku.overlay.OverlayBridge 收字符串、吐状态。
 * 主 App 只依赖 OverlayBridge，可以直接把整个 module 删掉而不影响其他功能。
 */
plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    compileSdk = 37
    namespace = "com.ziliaoku.overlay"

    defaultConfig {
        minSdk = 24
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    // ContextCompat / NotificationCompat
    implementation("androidx.appcompat:appcompat:1.7.1")
}
