package io.magpie.phone;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.*;
import android.widget.*;
import java.util.ArrayList;

public class MainActivity extends Activity implements Hub.Screen {
    private static final int PHOTOS = 1, CAMERA = 2, SCAN = 3, TRASH = 4, FILE = 5, WRITE = 6;
    private static final String LOCATION = Manifest.permission.ACCESS_MEDIA_LOCATION;
    private TextView status, info;
    private Button connect, scan, file, forget, permission, battery;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private TextView text(LinearLayout layout, String label, int size, int color, int margin) {
        TextView t = new TextView(this);
        t.setText(label);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setPadding(0, dp(margin), 0, 0);
        layout.addView(t);
        return t;
    }
    private Button button(LinearLayout layout, String label, boolean primary, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(15);
        b.setTextColor(primary ? Color.WHITE : 0xff0069ca);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(primary ? 0xff0071e3 : 0xffe6effc);
        bg.setCornerRadius(dp(18));
        b.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(52));
        lp.topMargin = dp(12);
        layout.addView(b, lp);
        b.setOnClickListener(v -> action.run());
        return b;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Hub.init(this);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(0xfff5f5f7);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(dp(26), dp(64), dp(26), dp(48));
        scroll.addView(layout);
        text(layout, "MAGPIE    /    手机互联", 14, 0xff0071e3, 10).setTypeface(Typeface.DEFAULT_BOLD);
        status = text(layout, "", 30, 0xff19191d, 24);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        info = text(layout, "", 16, 0xff65656b, 16);
        info.setMinHeight(dp(108));
        permission = button(layout, "授权访问照片和视频", true, this::authorize);
        scan = button(layout, "扫码连接", true, this::camera);
        file = button(layout, "从图片识别二维码", false, () ->
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE), FILE));
        connect = button(layout, "连接上次的电脑", true, Hub::resume);
        battery = button(layout, "允许息屏后保持连接", false, this::battery);
        forget = button(layout, "断开并忘记电脑", false, Hub::forget);
        String scope = Gallery.PERMANENT ? "本机系统没有回收站，从电脑删除的照片和视频会永久删除，每次都需在本机确认。" : "删除需在本机确认，照片和视频进入系统回收站。";
        text(layout, "请连接同一局域网，只扫描自己电脑上的配对码。\n\n连接后电脑可浏览并保存已授权的照片和视频，包括原图中的位置信息。" + scope +
                "\n\n连接后可以息屏或切到其他应用，通知栏会显示连接状态。华为、小米等手机息屏仍会断开时，请点上面的「允许息屏后保持连接」，" +
                "并在系统设置的应用启动管理（或省电策略）里允许 Magpie 后台活动。", 14, 0xff686870, 26);
        setContentView(scroll);
        update();
    }

    private boolean granted(String p) { return Hub.granted(p); }
    private boolean unrestricted() { return getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()); }
    private void authorize() {
        ArrayList<String> list = new ArrayList<>();
        list.add(Hub.READ);
        if (!Hub.READ_VIDEO.equals(Hub.READ)) list.add(Hub.READ_VIDEO);
        if (Build.VERSION.SDK_INT >= 34) list.add(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED);
        list.add(LOCATION);
        if (Gallery.PERMANENT) list.add(Hub.WRITE);
        if (Build.VERSION.SDK_INT >= 33) list.add(Manifest.permission.POST_NOTIFICATIONS);
        requestPermissions(list.toArray(new String[0]), PHOTOS);
    }
    private void battery() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
            catch (Exception ignored) { info.setText("请在系统设置的电池或应用启动管理里允许 Magpie 后台运行。"); }
        }
    }
    @Override public void update() {
        status.setText(Hub.title);
        info.setText(Hub.info);
        boolean idle = Hub.link == null, saved = Hub.prefs.contains("data");
        boolean writable = !Gallery.PERMANENT || granted(Hub.WRITE);
        permission.setVisibility(Hub.limited() || !Hub.videos() || !granted(LOCATION) || !writable ? View.VISIBLE : View.GONE);
        if (Hub.authorized()) permission.setText(Hub.limited() ? "管理可访问的照片和视频" : !Hub.videos() ? "授权访问视频" : !writable ? "授权删除照片" : "授权读取原图位置信息");
        scan.setVisibility(idle && Hub.authorized() ? View.VISIBLE : View.GONE);
        file.setVisibility(scan.getVisibility());
        connect.setVisibility(idle && Hub.authorized() && saved ? View.VISIBLE : View.GONE);
        battery.setVisibility(unrestricted() || (idle && !saved) ? View.GONE : View.VISIBLE);
        forget.setVisibility(!idle || saved ? View.VISIBLE : View.GONE);
    }
    private void camera() {
        if (!granted(Manifest.permission.CAMERA)) requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
        else startActivityForResult(new Intent(this, ScanActivity.class), SCAN);
    }
    @Override public void onRequestPermissionsResult(int code, String[] p, int[] results) {
        super.onRequestPermissionsResult(code, p, results);
        if (code == CAMERA && granted(Manifest.permission.CAMERA)) camera();
        if (code == PHOTOS) {
            if (!Hub.authorized()) info.setText("需要照片权限。若已拒绝，请在系统设置中允许访问照片。");
            else Hub.poke();
        }
        if (code == WRITE) {
            if (granted(Hub.WRITE)) askDelete(pendingCount);
            else Hub.finishTrash(false, "没有删除权限，请在手机端允许 Magpie 管理存储");
        }
        update();
    }

    // Called by Hub when the computer asks to delete (only while we are in front), and on resume.
    @Override public void confirmTrash() {
        ArrayList<Uri> uris = Hub.claimTrash();
        if (uris == null) return;
        if (!Gallery.PERMANENT) {
            try {
                PendingIntent request = MediaStore.createTrashRequest(getContentResolver(), uris, true);
                startIntentSenderForResult(request.getIntentSender(), TRASH, null, 0, 0, 0);
            } catch (Exception e) { Hub.finishTrash(false, "无法打开系统删除确认"); }
        } else if (!granted(Hub.WRITE)) {
            pendingCount = uris.size();
            requestPermissions(new String[]{Hub.WRITE}, WRITE);
        } else askDelete(uris.size());
    }
    private int pendingCount;
    private void askDelete(int n) {
        new AlertDialog.Builder(this)
                .setTitle("永久删除 " + n + " 项照片或视频？")
                .setMessage("电脑请求从本机删除这些照片或视频。本机系统没有回收站，删除后无法恢复。\n\n" +
                        "如果是「移动到电脑」，它们已在电脑上保存并校验。")
                .setPositiveButton("删除", (d, w) -> Hub.deletePermanently())
                .setNegativeButton("取消", (d, w) -> Hub.finishTrash(false, null))
                .setOnCancelListener(d -> Hub.finishTrash(false, null))
                .show();
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == TRASH) Hub.finishTrash(result == RESULT_OK, null);
        else if (result == RESULT_OK && data != null) {
            if (code == SCAN) Hub.pair(data.getStringExtra("code"));
            if (code == FILE) Hub.events.execute(() -> {
                try {
                    ImageDecoder.Source input = ImageDecoder.createSource(getContentResolver(), data.getData());
                    Bitmap image = ImageDecoder.decodeBitmap(input, (decoder, meta, src) -> {
                        decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                        decoder.setTargetSampleSize(Math.max(1, Math.max(meta.getSize().getWidth(), meta.getSize().getHeight()) / 1200));
                    });
                    String qr = ScanActivity.decode(image);
                    runOnUiThread(() -> Hub.pair(qr));
                } catch (Exception e) { runOnUiThread(() -> info.setText("无法识别配对码，请重试。")); }
            });
        }
    }
    @Override protected void onResume() {
        super.onResume();
        Hub.screen = this;
        Hub.wake();
        Hub.poke();
        update();
        confirmTrash();
    }
    @Override protected void onPause() {
        if (Hub.screen == this) Hub.screen = null;
        super.onPause();
    }
}
