# sherpa-onnx 的 Kotlin 类名会被 JNI 按名字反查，混淆后 native 方法找不到类会直接崩。
-keep class com.k2fsa.sherpa.onnx.** { *; }
-keepclassmembers class com.k2fsa.sherpa.onnx.** { *; }
-dontwarn com.k2fsa.sherpa.onnx.**