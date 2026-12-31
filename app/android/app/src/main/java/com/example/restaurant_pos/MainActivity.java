package com.example.restaurant_pos;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;

public final class MainActivity extends FlutterActivity {
    private static final int REQUEST = 4563;
    private MethodChannel.Result waiting;
    private Intent start;

    @Override public void configureFlutterEngine(FlutterEngine engine) {
        super.configureFlutterEngine(engine);
        Bills.register(this, engine);
        new MethodChannel(engine.getDartExecutor().getBinaryMessenger(), "restaurant/captain")
            .setMethodCallHandler((call, result) -> {
                if ("stop".equals(call.method)) {
                    cancelRequest();
                    stopService(new Intent(this, PickupService.class));
                    result.success(false);
                } else if ("start".equals(call.method) && waiting == null) {
                    String origin = call.argument("url");
                    String token = call.argument("token");
                    if (origin == null || !origin.startsWith("https://") ||
                            token == null || !token.startsWith("pos_")) {
                        result.error("https", "Use HTTPS and a named captain login.", null);
                        return;
                    }
                    waiting = result;
                    start = new Intent(this, PickupService.class)
                        .putExtra("url", origin).putExtra("token", token);
                    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST);
                    } else {
                        enable();
                    }
                } else result.notImplemented();
            });
    }

    private void cancelRequest() {
        if (waiting != null) waiting.success(false);
        waiting = null;
        start = null;
    }

    private void enable() {
        if (waiting == null) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!PickupService.allowed(manager)) {
            cancelRequest();
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(start);
            else startService(start);
            waiting.success(true);
        } catch (RuntimeException e) {
            waiting.error("start", "Unable to start alerts.", null);
        }
        waiting = null;
        start = null;
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == REQUEST) enable();
    }

    @Override protected void onDestroy() {
        cancelRequest();
        if (isFinishing()) stopService(new Intent(this, PickupService.class));
        super.onDestroy();
    }
}
