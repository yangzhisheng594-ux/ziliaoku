import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "com.ziliaoku.app"
    // 打包用的 assets 目录改到 E 盘独立目录。
    // 原因：这台机器上的文件保护驱动会拦 src/main/assets 下的删除，旧前端 bundle 一直堆积
    // （1.0.46 那次带进 3375 个历史文件、264MB 垃圾），而 E 盘能正常清空重铺。
    sourceSets {
        getByName("main") {
            assets.setSrcDirs(listOf("E:/zlk-build/android-assets"))
        }
    }
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.ziliaoku.app"
        minSdk = 24
        targetSdk = 37
        // 版本号按 docs/10 规范：主×1000 + 次×100 + 修订（1.0.0 → 1000），不用 Tauri 默认的 ×1e6
        versionCode = run {
            val parts = tauriProperties.getProperty("tauri.android.versionName", "0.2.0").split('.')
            (parts.getOrNull(0)?.toIntOrNull() ?: 0) * 1000 +
                (parts.getOrNull(1)?.toIntOrNull() ?: 0) * 100 +
                (parts.getOrNull(2)?.toIntOrNull() ?: 0)
        }
        versionName = tauriProperties.getProperty("tauri.android.versionName", "0.2.0")
        // 只出 arm64：多带三份 sherpa/onnxruntime 的 .so 会白白多出十几 MB
        ndk { abiFilters += listOf("arm64-v8a") }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    // 模型走 AssetManager 直接读原始字节（sherpa 用 AASSET_MODE_BUFFER + getBuffer），压缩过的 asset 拿不到缓冲区。
    // 0.8.13 及之前只禁了 onnx，tokens.txt 在包里是 DEFLATE 的，一并禁掉。
    androidResources {
        noCompress += listOf("onnx", "txt")
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    // 悬浮字幕独立模块：App 只认 OverlayBridge 接口，UI 全在模块里，可整包抽走
    implementation(project(":zlk-overlay"))
    // 本机离线语音识别（sherpa-onnx JNI + Kotlin API），模型在 src/main/assets/asr
    // 注意：libs/sherpa-onnx.aar 里的 libsherpa-onnx-jni.so 是【动态链接】onnxruntime 的，
    // 必须同时把 libs/libonnxruntime-arm64.so 放进 jniLibs/arm64-v8a/libonnxruntime.so，
    // 否则运行期 dlopen 报 "library libonnxruntime.so not found"，引擎永远起不来（0.8.5~0.8.14 的事故）。
    implementation(files("libs/sherpa-onnx.aar"))
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
