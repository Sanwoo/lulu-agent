package com.lulu.app;

import android.Manifest;
import android.app.Activity;
import android.app.Application;
import android.app.Fragment;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.lang.ref.WeakReference;

import static android.content.Context.AUDIO_SERVICE;
import static android.content.Context.MODE_PRIVATE;

public final class LuluAudioBridge {
    private static native void registerVm();
    private static Application instance;
    private static final AudioAttributes VOICE_ATTRIBUTES = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    private static volatile WeakReference<Activity> activity = new WeakReference<>(null);
    private static int focusChange;
    private static String audioInterruption = "";
    private static AudioManager manager;
    private static AudioFocusRequest focusRequest;
    private static int previousMode;
    private static int previousVolumeStream = AudioManager.USE_DEFAULT_STREAM_TYPE;
    private static WeakReference<Activity> voiceVolumeActivity = new WeakReference<>(null);
    private static boolean ownsStreams;
    private static boolean ownsSpeakerRoute;
    private static long audioGeneration;
    private static volatile boolean permissionPending;
    private static volatile boolean permissionCancelled;

    public static void initialize(Application app) {
        instance = app;
        registerVm();
    }

    public static void foreground(Activity owner) {
        activity = new WeakReference<>(owner);
    }

    public static synchronized void background(Activity owner) {
        if (activity.get() != owner) return;
        restoreVolumeControlStream(owner);
        activity.clear();
        audioInterruption = "ACTIVITY_PAUSED";
        if (!ownsStreams) endVoiceAudio();
    }

    public static String voicePermission() {
        if (instance == null) return "unavailable";
        if (Build.VERSION.SDK_INT < 23) return "granted";
        // 权限状态只反映系统授权结果；窗口失焦（通知栏、系统弹窗等）不能伪装成 undetermined，
        // 否则 UI 会误报未授权并启动权限轮询。
        if (instance.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            return "granted";
        }
        if (permissionPending) return "undetermined";
        if (permissionCancelled) return "cancelled";
        return instance.getSharedPreferences("voice-permission", MODE_PRIVATE).getBoolean("asked", false) ? "denied" : "undetermined";
    }

    public static String requestVoicePermission() {
        final String state = voicePermission();
        if (instance != null && Build.VERSION.SDK_INT >= 23 && instance.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return state;
        if (!("undetermined".equals(state) || "cancelled".equals(state)) || permissionPending) return state;
        final Activity owner = activity.get();
        if (owner == null || Build.VERSION.SDK_INT < 23) return "unavailable";
        permissionCancelled = false;
        permissionPending = true;
        new Handler(Looper.getMainLooper()).post(() -> {
            if (activity.get() != owner || owner.isFinishing()) { permissionPending = false; return; }
            try {
                owner.getFragmentManager().beginTransaction().add(new VoicePermissionFragment(), "lulu-voice-permission").commit();
            } catch (RuntimeException error) { permissionPending = false; }
        });
        return "undetermined";
    }

    /** Application has no permission-result callback; this fragment owns that one request. */
    public static final class VoicePermissionFragment extends Fragment {
        private boolean requested;

        @Override public void onResume() {
            super.onResume();
            if (!requested) {
                requested = true;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 7401);
            }
        }

        @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
            if (code == 7401) {
                permissionCancelled = results.length == 0;
                if (!permissionCancelled)
                    instance.getSharedPreferences("voice-permission", MODE_PRIVATE).edit().putBoolean("asked", true).apply();
                permissionPending = false;
                getFragmentManager().beginTransaction().remove(this).commitAllowingStateLoss();
            }
        }
    }

    public static synchronized String beginVoiceAudio(boolean capture, boolean resumeFocus) {
        if (instance == null || activity.get() == null)
            return "ACTIVITY_NOT_RESUMED: Android audio requires a resumed Activity";
        if (resumeFocus && !"ready".equals(voiceWakeFocus())) {
            String code = "waiting".equals(voiceWakeFocus()) ? "AUDIO_FOCUS_NOT_READY" : audioInterruption;
            return code + ": Android focus changed before the audio stream could reopen";
        }
        if (!resumeFocus) endVoiceAudio();
        final long generation = audioGeneration;
        try {
            if (!resumeFocus) {
                manager = (AudioManager) instance.getSystemService(AUDIO_SERVICE);
                if (manager == null) return "AUDIO_SERVICE_UNAVAILABLE: Android AudioManager is unavailable";
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(VOICE_ATTRIBUTES)
                    .setOnAudioFocusChangeListener(change -> {
                        synchronized (LuluAudioBridge.class) {
                            if (generation != audioGeneration) return;
                            focusChange = change;
                            if (change < 0) audioInterruption = focusCode(change);
                        }
                    }, new Handler(Looper.getMainLooper())).build();
                int result = manager.requestAudioFocus(focusRequest);
                if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                    endVoiceAudio();
                    return "AUDIOFOCUS_REQUEST_FAILED: requestAudioFocus returned " + result;
                }
                focusChange = AudioManager.AUDIOFOCUS_GAIN;
            }
            audioInterruption = "";
            previousMode = manager.getMode();
            ownsStreams = true;
            if (capture) manager.setMode(AudioManager.MODE_IN_COMMUNICATION);
            selectVoiceSpeaker();
            final Activity owner = activity.get();
            if (owner != null) owner.runOnUiThread(() -> {
                synchronized (LuluAudioBridge.class) {
                    if (generation != audioGeneration || !ownsStreams || activity.get() != owner) return;
                    if (voiceVolumeActivity.get() != owner) {
                        previousVolumeStream = owner.getVolumeControlStream();
                        voiceVolumeActivity = new WeakReference<>(owner);
                    }
                    owner.setVolumeControlStream(VOICE_ATTRIBUTES.getVolumeControlStream());
                }
            });
            return "";
        } catch (RuntimeException error) {
            endVoiceAudio();
            return "AUDIO_FOCUS_SETUP_FAILED: " + error;
        }
    }

    public static synchronized void endVoiceStreams() {
        closeVoiceRoute();
        if (voiceWakeFocus().isEmpty()) endVoiceAudio();
    }

    public static synchronized void endVoiceAudio() {
        ++audioGeneration;
        closeVoiceRoute();
        if (manager != null && focusRequest != null) manager.abandonAudioFocusRequest(focusRequest);
        focusChange = 0;
        focusRequest = null;
        manager = null;
    }

    private static void closeVoiceRoute() {
        if (!ownsStreams) return;
        ownsStreams = false;
        final Activity owner = voiceVolumeActivity.get();
        if (owner != null) owner.runOnUiThread(() -> {
            synchronized (LuluAudioBridge.class) {
                if (!ownsStreams) restoreVolumeControlStream(owner);
            }
        });
        if (ownsSpeakerRoute) {
            if (Build.VERSION.SDK_INT >= 31) manager.clearCommunicationDevice();
            else manager.setSpeakerphoneOn(false);
            ownsSpeakerRoute = false;
        }
        if (manager.getMode() == AudioManager.MODE_IN_COMMUNICATION) manager.setMode(previousMode);
    }

    private static String focusCode(int change) {
        switch (change) {
            case AudioManager.AUDIOFOCUS_LOSS: return "AUDIOFOCUS_LOSS";
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT: return "AUDIOFOCUS_LOSS_TRANSIENT";
            case AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK: return "AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK";
            default: return "AUDIOFOCUS_CHANGE_" + change;
        }
    }

    public static synchronized String voiceWakeFocus() {
        if (focusRequest == null || activity.get() == null
                || !(audioInterruption.equals("AUDIOFOCUS_LOSS_TRANSIENT")
                    || audioInterruption.equals("AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK"))) return "";
        return focusChange == AudioManager.AUDIOFOCUS_GAIN ? "ready" : "waiting";
    }

    /** Use the loudspeaker for hands-free voice; retain an active headset route. */
    private static void selectVoiceSpeaker() {
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo current = manager.getCommunicationDevice();
            if (current != null && current.getType() != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                    && current.getType() != AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return;
            for (AudioDeviceInfo device : manager.getAvailableCommunicationDevices()) {
                if (device.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                    ownsSpeakerRoute = manager.setCommunicationDevice(device);
                    return;
                }
            }
        } else if (!manager.isSpeakerphoneOn() && !manager.isBluetoothScoOn() && !manager.isWiredHeadsetOn()) {
            manager.setSpeakerphoneOn(true);
            ownsSpeakerRoute = true;
        }
    }

    private static void restoreVolumeControlStream(Activity owner) {
        if (voiceVolumeActivity.get() != owner) return;
        owner.setVolumeControlStream(previousVolumeStream);
        voiceVolumeActivity.clear();
    }

    public static synchronized String voiceAudioInterruption() { return audioInterruption; }
}
