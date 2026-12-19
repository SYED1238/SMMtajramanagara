-keepattributes *Annotation*
-keepclassmembers class in.foodbliz.smm.staff.WebAppInterface {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
