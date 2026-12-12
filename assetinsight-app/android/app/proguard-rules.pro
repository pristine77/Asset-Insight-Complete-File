# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# Release builds are shrunk and obfuscated with R8 since 2026-12-12 (Google Play:
# "DEX code optimization is below our threshold", obfuscation 2%, fix by Feb 2027).
# Keep file names and line numbers so Play can map crash reports back to the code;
# the mapping file travels inside the app bundle.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Native code finds these classes and methods by name through JNI, and these
# libraries ship no keep rules of their own.
-keep class com.margelo.nitro.** { *; }
-keep class com.shopify.reactnative.skia.** { *; }
-keep class com.worklets.** { *; }

# Camera lots are saved on the phone and sent to JavaScript as JSON through Gson:
# field and enum names are the JSON keys, and saved drafts must still read back.
-keep class expo.modules.auctioncamera.viewextensions.LotMode { *; }
-keep class expo.modules.auctioncamera.viewextensions.FocusBox { *; }
-keep class expo.modules.auctioncamera.viewextensions.CapturedFile { *; }
-keep class expo.modules.auctioncamera.viewextensions.VideoFile { *; }
-keep class expo.modules.auctioncamera.viewextensions.LotPayload { *; }
