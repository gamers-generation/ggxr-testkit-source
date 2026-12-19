# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# GGXR: the output page's bridge (OutputPresentation.Outbound.post) is called from JavaScript by name.
-keepclassmembers class com.gamersgeneration.ggxr.OutputPresentation$Outbound {
    @android.webkit.JavascriptInterface <methods>;
}

# GGXR: the display helper is started by name with app_process (SystemDisplayPlugin), never referenced from code paths R8
# can see, so its entry point must survive minification.
-keep class com.gamersgeneration.ggxr.helper.HelperMain {
    public static void main(java.lang.String[]);
}
