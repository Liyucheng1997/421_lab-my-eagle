package io.magpie.phone;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.*;

// Foreground service that keeps the process, CPU and Wi-Fi awake while linked, so the
// connection survives the screen turning off. It owns no state; Hub does.
public class KeepAlive extends Service {
    private static final int LINK = 1, TRASH = 2;
    private static final String STOP = "io.magpie.phone.STOP";
    static boolean running;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;

    static void start(Context c) {
        if (running) return;
        try {
            c.startForegroundService(new Intent(c, KeepAlive.class));
            running = true;
        } catch (Exception ignored) {} // background start refused: the link still works while in front
    }
    static void stop(Context c) {
        if (!running) return;
        running = false;
        c.stopService(new Intent(c, KeepAlive.class));
    }
    static void refresh(Context c) {
        if (running) c.getSystemService(NotificationManager.class).notify(LINK, build(c));
    }

    private static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("link", "连接状态", NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel("trash", "删除确认", NotificationManager.IMPORTANCE_HIGH));
    }
    private static PendingIntent open(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
    }
    @SuppressWarnings("deprecation")
    private static Notification build(Context c) {
        channels(c);
        String text = Hub.info.contains("\n") ? Hub.info.substring(0, Hub.info.indexOf('\n')) : Hub.info;
        return new Notification.Builder(c, "link")
                .setSmallIcon(android.R.drawable.ic_menu_gallery)
                .setContentTitle("Magpie · " + Hub.title)
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(open(c))
                .addAction(new Notification.Action.Builder(null, "断开",
                        PendingIntent.getService(c, 1, new Intent(c, KeepAlive.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)).build())
                .build();
    }
    // The computer asked to delete while the app is in the background: the system
    // confirmation needs an Activity, so ask the user to open it.
    static void askTrash(Context c, int n) {
        channels(c);
        c.getSystemService(NotificationManager.class).notify(TRASH, new Notification.Builder(c, "trash")
                .setSmallIcon(android.R.drawable.ic_menu_delete)
                .setContentTitle("电脑请求删除 " + n + " 项照片或视频")
                .setContentText("点此打开 Magpie 确认，3 分钟内有效")
                .setCategory(Notification.CATEGORY_CALL)
                .setAutoCancel(true)
                .setContentIntent(open(c))
                .build());
    }
    static void clearTrash(Context c) { c.getSystemService(NotificationManager.class).cancel(TRASH); }

    @SuppressWarnings("deprecation")
    @Override public void onCreate() {
        super.onCreate();
        Hub.init(this);
        cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Magpie:link");
        cpu.setReferenceCounted(false);
        cpu.acquire();
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Magpie:link");
        wifi.setReferenceCounted(false);
        wifi.acquire();
    }
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        startForeground(LINK, build(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        if (intent != null && STOP.equals(intent.getAction())) Hub.pause();
        else if (Hub.link == null && !running) stopSelf(); // stale restart after the process died
        return START_NOT_STICKY;
    }
    @Override public void onDestroy() {
        running = false;
        if (wifi.isHeld()) wifi.release();
        if (cpu.isHeld()) cpu.release();
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
