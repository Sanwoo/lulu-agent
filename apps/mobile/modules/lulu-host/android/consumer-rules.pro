# This bridge is reached by JNI before the QuickJS runtime starts.
-keep class com.lulu.mobile.host.LuluFetch {
    static void start(long, java.lang.String, java.lang.String, java.lang.String, byte[]);
    static void cancel(long);
    native <methods>;
}

# Rust resolves the shared Android platform ports by name and descriptor.
-keep,allowoptimization class com.lulu.app.LuluAudioBridge {
    static java.lang.String voiceWakeFocus();
    static java.lang.String voiceAudioInterruption();
    static java.lang.String voicePermission();
    static java.lang.String requestVoicePermission();
    static java.lang.String beginVoiceAudio(boolean, boolean);
    static void endVoiceAudio();
    static void endVoiceStreams();
    native <methods>;
}

-keep,allowoptimization class com.lulu.app.MiotLoginDialog {
    static boolean open(long, java.lang.String, boolean);
    static void close(long);
    native <methods>;
}

-keep,allowoptimization class com.lulu.app.ScheduleBridge {
    static boolean isPermissionRequestPending();
    static java.lang.String permission();
    static java.lang.String requestPermission();
    static java.lang.String exactAlarmStatusJson();
    static boolean openExactAlarmSettings();
    static java.lang.String syncUpcomingAlarms(java.lang.String);
    static boolean cancelAlarm(java.lang.String);
    static void syncQuietHours(java.lang.String);
    static java.lang.String postNotification(java.lang.String);
    static java.lang.String setKeepAlive(boolean, boolean, double);
    static java.lang.String drainEventsJson();
    static void foreground(boolean);
    native <methods>;
}

-keep,allowoptimization class com.lulu.app.DeviceCameraBridge {
    static boolean isPermissionRequestPending();
    static float queryHfovDeg(int);
    static java.lang.String permission();
    static java.lang.String requestPermission();
    static com.lulu.app.DeviceCameraBridge create(java.lang.String, int, int, int);
    void reconfigure(int, int);
    long[] status();
    java.lang.String failure();
    com.lulu.app.DeviceCameraBridge$Snapshot jpeg(int);
    com.lulu.app.DeviceCameraBridge$FacesSnapshot facesSnapshot();
    com.lulu.app.DeviceCameraBridge$CropResult cropJpeg(float, float, float, float, int, int);
    void close();
    native <methods>;
}

-keep,allowoptimization class com.lulu.app.DeviceCameraBridge$Snapshot {
    <fields>;
}

-keep,allowoptimization class com.lulu.app.DeviceCameraBridge$FacesSnapshot {
    <fields>;
}

-keep,allowoptimization class com.lulu.app.DeviceCameraBridge$CropResult {
    <fields>;
}

-keep,allowoptimization class com.lulu.app.CameraMedia {
    static com.lulu.app.CameraMedia create(java.lang.String);
    void close();
    void release();
    void reset();
    void fail(java.lang.String);
    java.lang.String renderFailure();
    void feed(byte[], int, int, int, byte[], long, long);
    long[] status();
    com.lulu.app.CameraMedia$Snapshot jpeg();
    native <methods>;
}

-keep,allowoptimization class com.lulu.app.CameraMedia$Snapshot {
    <fields>;
}
