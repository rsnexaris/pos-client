package com.example.restaurant_pos;

import android.app.*;
import android.content.Intent;
import android.os.*;
import org.json.*;
import java.io.*;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;
import java.util.HashSet;
import java.util.Set;

public final class PickupService extends Service {
    private static final String SHIFT = "captain_shift", READY = "kitchen_ready";
    private static final int STATUS = 801, PICKUP = 802;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<String> posted = new HashSet<>();
    private NotificationManager manager;
    private volatile Thread worker;

    static boolean allowed(NotificationManager nm) {
        if (!nm.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ready = new NotificationChannel(READY, "Food ready", NotificationManager.IMPORTANCE_HIGH);
            ready.enableVibration(true);
            nm.createNotificationChannel(ready);
            nm.createNotificationChannel(new NotificationChannel(SHIFT, "Shift connection", NotificationManager.IMPORTANCE_LOW));
            return nm.getNotificationChannel(READY).getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        return true;
    }

    @Override public IBinder onBind(Intent i) { return null; }

    private Notification.Builder notification(String channel) {
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ?
            new Notification.Builder(this,channel) : new Notification.Builder(this);
        return b.setSmallIcon(android.R.drawable.ic_dialog_info)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(PendingIntent.getActivity(this,0,open,PendingIntent.FLAG_IMMUTABLE));
    }

    private Notification status(String text) {
        return notification(SHIFT).setContentTitle("Captain pickup alerts").setContentText(text)
            .setOngoing(true).setOnlyAlertOnce(true).setPriority(Notification.PRIORITY_LOW).build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        manager = getSystemService(NotificationManager.class);
        startForeground(STATUS, status("Connecting to the kitchen…"));
        clear();
        String url = intent.getStringExtra("url"), token = intent.getStringExtra("token");
        worker = new Thread(() -> watch(url, token, startId), "kitchen-alerts");
        worker.start();
        return START_NOT_STICKY;
    }

    private void watch(String origin, String token, int startId) {
        Thread owner = Thread.currentThread();
        String cursor = "";
        int delay = 1000;
        while (worker == owner) {
            HttpsURLConnection c = null;
            try {
                URL endpoint = new URL(origin + "/api/pos/notifications?cursor=" + cursor);
                c = (HttpsURLConnection)endpoint.openConnection();
                c.setInstanceFollowRedirects(false);
                c.setRequestProperty("Authorization", "Bearer " + token);
                c.setUseCaches(false);
                c.setConnectTimeout(8000);
                c.setReadTimeout(32000);
                int code = c.getResponseCode();
                if (code == 401 || code == 403 || !allowed(manager)) {
                    main.post(() -> { if (worker == owner) stopSelf(startId); });
                    return;
                }
                if (code != 200) throw new IOException();
                StringBuilder data = new StringBuilder();
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(c.getInputStream(),"UTF-8"))) {
                    String line;
                    while ((line = reader.readLine()) != null) data.append(line);
                }
                JSONObject response = new JSONObject(data.toString());
                JSONArray queue = response.getJSONArray("alerts");
                cursor = response.getString("cursor");
                if (!cursor.matches("[0-9a-f]{64}")) { cursor = ""; throw new IOException(); }
                main.post(() -> { if (worker == owner) display(queue); });
                delay = 1000;
            } catch (IOException | JSONException e) {
                main.post(() -> {
                    if (worker == owner) manager.notify(STATUS, status("Offline · reconnecting to kitchen"));
                });
                try { Thread.sleep(delay); } catch (InterruptedException stopped) { return; }
                delay = Math.min(30000, delay * 2);
            } finally {
                if (c != null) c.disconnect();
            }
        }
    }

    private void display(JSONArray queue) {
        Set<String> current = new HashSet<>();
        for (int i=0; i<queue.length(); i++) {
            JSONObject a = queue.optJSONObject(i);
            if (a == null) continue;
            String key = a.optString("key");
            current.add(key);
            if (posted.contains(key)) continue;
            String title = a.optString("station") + " ready · " + a.optString("seat");
            StringBuilder body = new StringBuilder("#").append(a.optInt("ticket"));
            JSONArray items = a.optJSONArray("items");
            for (int j=0; items != null && j<items.length(); j++) {
                JSONObject item = items.optJSONObject(j);
                if (item != null) body.append(" · ").append(item.optInt("qty")).append(" × ").append(item.optString("title"));
            }
            manager.notify(key, PICKUP, notification(READY)
                .setContentTitle(title).setContentText(body.toString())
                .setStyle(new Notification.BigTextStyle().bigText(body.toString()))
                .setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL)
                .setAutoCancel(true).build());
        }
        for (String old : posted) if (!current.contains(old)) manager.cancel(old, PICKUP);
        posted.clear();
        posted.addAll(current);
        manager.notify(STATUS,status("Connected · " + posted.size() + " waiting for pickup"));
    }

    private void clear() {
        Thread old = worker;
        worker = null;
        if (old != null) old.interrupt();
        for (String key : posted) manager.cancel(key, PICKUP);
        posted.clear();
    }

    @Override public void onDestroy() {
        clear();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
