package io.magpie.phone;

import android.Manifest;
import android.content.*;
import android.database.ContentObserver;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import org.json.*;
import java.util.ArrayList;
import java.util.concurrent.*;

// Process-wide connection state. The Activity is only a view on it, so the link keeps
// running while the screen is off; KeepAlive (a foreground service) keeps the process awake.
final class Hub {
    interface Screen { void update(); void confirmTrash(); }

    static final Handler ui = new Handler(Looper.getMainLooper());
    static final ExecutorService events = Executors.newSingleThreadExecutor();
    static final String READ = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
    static final String READ_VIDEO = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_VIDEO : READ;
    static final String WRITE = Manifest.permission.WRITE_EXTERNAL_STORAGE;
    private static final long GIVE_UP = 10 * 60 * 1000;

    static Context app;
    static SharedPreferences prefs;
    static Link link;
    static Screen screen; // set only while the Activity is in front
    static String title = "连接电脑", info = "在电脑的素材库侧栏打开「手机互联」，用本机扫描二维码。";

    private static Link waiting;
    private static int waitingReq;
    private static ArrayList<Uri> waitingUris;
    private static boolean claimed;
    private static long offlineSince;
    private static boolean paused; // user pressed 断开: no automatic reconnect until they connect again

    private static final Runnable changed = () -> signal(link, "changed", 0, false, null);
    private static final Runnable retry = () -> {
        if (link == null && prefs.contains("data") && authorized()) resume();
    };
    private static final Runnable expire = () -> finishTrash(false, "手机端没有及时确认，已取消删除");

    static void init(Context context) {
        if (app != null) return;
        app = context.getApplicationContext();
        prefs = app.getSharedPreferences("computer", Context.MODE_PRIVATE);
        ContentObserver observer = new ContentObserver(ui) {
            @Override public void onChange(boolean self) {
                ui.removeCallbacks(changed);
                ui.postDelayed(changed, 650);
            }
        };
        app.getContentResolver().registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, observer);
        app.getContentResolver().registerContentObserver(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, observer);
    }

    static boolean granted(String p) { return app.checkSelfPermission(p) == 0; }
    static boolean limited() { return !granted(READ); }
    static boolean videos() { return granted(READ_VIDEO); }
    static boolean authorized() {
        return !limited() || (Build.VERSION.SDK_INT >= 34 && granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED));
    }

    static void show(String t, String i) {
        title = t;
        info = i;
        if (screen != null) screen.update();
        KeepAlive.refresh(app);
    }

    static void resume() { pair(prefs.getString("data", "")); }
    static void pair(String raw) {
        try {
            JSONObject data = new JSONObject(raw);
            String host = data.getString("host");
            if (data.getInt("magpie") != 1 || !host.matches("[0-9.]{7,15}") ||
                    !data.getString("pin").matches("[a-f0-9]{64}") || data.getInt("port") < 1 ||
                    data.getInt("port") > 65535 || !(data.has("token") || data.has("key"))) throw new JSONException("qr");
            ui.removeCallbacks(retry);
            disconnect();
            paused = false;
            link = new Link(data);
            link.start();
            KeepAlive.start(app);
            show("正在连接…", host);
        } catch (Exception e) { show(title, "未识别到 Magpie 配对码，请重新扫码。"); }
    }
    private static void disconnect() {
        if (link != null) link.closeLink();
        link = null;
    }
    // User-initiated: drop the link but keep the pairing.
    static void pause() {
        ui.removeCallbacks(retry);
        disconnect();
        offlineSince = 0;
        paused = true;
        KeepAlive.stop(app);
        show("已断开", "点「连接上次的电脑」可重新连接。");
    }
    static void forget() {
        ui.removeCallbacks(retry);
        prefs.edit().clear().apply();
        disconnect();
        offlineSince = 0;
        KeepAlive.stop(app);
        show("已断开", "再次连接时请重新扫描电脑二维码。");
    }
    static void poke() { if (link != null) changed.run(); }
    // Returning to the app: reconnect at once instead of waiting for the next retry tick.
    static void wake() {
        if (link == null && !paused && prefs.contains("data") && authorized()) {
            offlineSince = 0;
            resume();
        }
    }

    static void online(Link source, String data, String name) {
        ui.post(() -> {
            if (source != link) return;
            prefs.edit().putString("data", data).apply();
            offlineSince = 0;
            show("已连接", name + "\n正在读取相册…");
        });
    }
    static void count(Link source, int images, int videos, boolean partial) {
        ui.post(() -> {
            if (source == link) show("已连接", "已共享 " + images + " 张照片" + (videos > 0 ? "、" + videos + " 段视频" : "") + (partial ? " · 部分授权" : "") +
                    "\n可以在电脑上浏览和整理了，手机可以息屏。");
        });
    }
    static void offline(Link source, boolean wasPaired) {
        ui.post(() -> {
            if (source != link) return;
            link = null;
            if (waiting == source) finishTrash(false, "连接已断开");
            long now = SystemClock.elapsedRealtime();
            if (wasPaired && offlineSince == 0) offlineSince = now;
            if (wasPaired && now - offlineSince < GIVE_UP) {
                show("连接已断开", "正在自动重连…\n请确认电脑上的 Magpie 已打开，并与手机在同一网络。");
                ui.postDelayed(retry, 5000);
            } else {
                offlineSince = 0;
                KeepAlive.stop(app);
                show("连接已断开", wasPaired ? "长时间连不上电脑，已停止重连。电脑端打开后点「连接上次的电脑」。" :
                        "请检查电脑与手机是否在同一网络，并确认配对码仍然有效。");
            }
        });
    }

    static void trash(Link source, int req, ArrayList<Uri> uris) {
        ui.post(() -> {
            if (source != link || waiting != null) {
                signal(source, "reply", req, false, waiting != null ? "手机上还有一个删除请求未处理" : null);
                return;
            }
            waiting = source;
            waitingReq = req;
            waitingUris = uris;
            claimed = false;
            ui.postDelayed(expire, 170000); // the computer gives up after 180 s
            if (screen != null) screen.confirmTrash();
            else KeepAlive.askTrash(app, uris.size());
        });
    }
    // The Activity takes the pending request once; null when there is none.
    static ArrayList<Uri> claimTrash() {
        if (waiting == null || claimed) return null;
        claimed = true;
        return waitingUris;
    }
    static void finishTrash(boolean ok, String error) {
        if (waiting == null) return;
        signal(waiting, "reply", waitingReq, ok, error);
        waiting = null;
        waitingUris = null;
        claimed = false;
        ui.removeCallbacks(expire);
        KeepAlive.clearTrash(app);
    }
    // Android 10 has no MediaStore trash: delete for good (legacy storage + WRITE_EXTERNAL_STORAGE).
    static void deletePermanently() {
        ArrayList<Uri> uris = waitingUris;
        if (uris == null) return;
        ui.removeCallbacks(expire);
        events.execute(() -> {
            int done = 0;
            String error = null;
            for (Uri uri : uris) {
                try { done += app.getContentResolver().delete(uri, null, null) > 0 ? 1 : 0; }
                catch (SecurityException e) { error = "系统不允许 Magpie 删除，请在手机端授予存储权限"; break; }
                catch (Exception e) { error = "删除失败：" + e.getMessage(); break; }
            }
            int n = done;
            String reason = n == uris.size() ? null :
                    (error != null ? error : "部分文件删除失败") + (n > 0 ? "（已删除 " + n + " 项）" : "");
            ui.post(() -> finishTrash(n == uris.size(), reason));
        });
    }

    private static void signal(Link target, String op, int req, boolean ok, String error) {
        if (target == null || !target.connected || target.stopped) return;
        events.execute(() -> {
            try {
                JSONObject m = new JSONObject().put("op", op).put("req", req).put("trashed", ok);
                if (error != null) m.put("error", error);
                target.send(m);
            } catch (Exception ignored) {}
        });
    }
}
