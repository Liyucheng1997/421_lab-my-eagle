package io.magpie.phone;

import android.content.*;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Size;
import org.json.*;
import java.io.*;
import java.security.MessageDigest;
import java.util.*;

import static android.provider.MediaStore.MediaColumns.*;

// All remote references must resolve to a row in our last authorized MediaStore snapshot.
final class Gallery {
    private static final Uri IMAGES = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    // Android 11+ moves photos to the system trash; Android 10 (and HarmonyOS on it) can only delete for good.
    static final boolean CAN_TRASH = true;
    static final boolean PERMANENT = Build.VERSION.SDK_INT < 30;
    private static final String[] FIELDS = {_ID, PERMANENT ? DATE_MODIFIED : GENERATION_MODIFIED,
            DISPLAY_NAME, SIZE, BUCKET_DISPLAY_NAME, VOLUME_NAME, DATE_TAKEN,
            PERMANENT ? DATE_ADDED : DATE_MODIFIED, RELATIVE_PATH};
    private static final String VISIBLE = PERMANENT ? "is_pending=0" : "is_pending=0 AND is_trashed=0";
    private final ContentResolver resolver;
    private final Map<String, Uri> photos = new HashMap<>();

    Gallery(ContentResolver resolver) { this.resolver = resolver; }

    // DCIM/Camera on most phones, DCIM/100MEDIA and the like on some; DCIM/Screenshots is not the camera.
    private static boolean camera(String path) {
        return path != null && path.matches("(?i)DCIM/(Camera|\\d{3}\\w*)(/.*)?");
    }

    private String key(Cursor c) {
        return c.getString(5) + "/" + c.getLong(0) + "/" + c.getLong(1) + "/" + c.getLong(3);
    }

    void list(Link link, boolean limited) throws Exception {
        photos.clear();
        try (Cursor c = resolver.query(IMAGES, FIELDS, VISIBLE, null,
                "date_added DESC, _id DESC")) {
            if (c == null) throw new IOException("请检查相册权限");
            link.send(new JSONObject().put("op", "begin").put("limited", limited));
            JSONArray page = new JSONArray();
            while (c.moveToNext()) {
                String id = key(c);
                photos.put(id, ContentUris.withAppendedId(MediaStore.Images.Media.getContentUri(c.getString(5)), c.getLong(0)));
                JSONObject item = new JSONObject().put("id", id).put("name", c.getString(2))
                        .put("size", c.getLong(3)).put("album", Objects.toString(c.getString(4), "其他"))
                        .put("camera", camera(c.getString(8)));
                // Time taken is missing for many saved pictures; the computer then goes by name, then by `saved`.
                if (c.getLong(6) > 0) item.put("time", c.getLong(6));
                long saved = c.getLong(PERMANENT ? 1 : 7); // DATE_MODIFIED either way, in seconds
                if (saved > 0) item.put("saved", saved * 1000);
                page.put(item);
                if (page.length() == 300) {
                    link.send(new JSONObject().put("op", "page").put("items", page));
                    page = new JSONArray();
                }
            }
            if (page.length() > 0) link.send(new JSONObject().put("op", "page").put("items", page));
            link.send(new JSONObject().put("op", "end"));
            link.count(photos.size(), limited);
        }
    }

    private Uri lookup(String id, boolean verify) throws IOException {
        Uri uri = photos.get(id);
        if (uri == null) throw new IOException("照片已变动，请刷新");
        if (verify) {
            try (Cursor c = resolver.query(uri, FIELDS, VISIBLE, null, null)) {
                if (c == null || !c.moveToFirst() || !id.equals(key(c))) throw new IOException("照片已变动，请刷新");
            }
        }
        return uri;
    }

    byte[] preview(String id, int edge) throws IOException {
        Bitmap image = resolver.loadThumbnail(lookup(id, false), new Size(edge, edge), null);
        try (ByteArrayOutputStream data = new ByteArrayOutputStream()) {
            if (!image.compress(Bitmap.CompressFormat.JPEG, edge > 500 ? 92 : 81, data)) throw new IOException("无法生成预览");
            return data.toByteArray();
        } finally { image.recycle(); }
    }

    private InputStream original(Uri uri) throws IOException {
        try {
            InputStream in = resolver.openInputStream(MediaStore.setRequireOriginal(uri));
            if (in == null) throw new IOException("无法读取原图");
            return in;
        } catch (UnsupportedOperationException | SecurityException e) {
            throw new IOException("需要原图权限，请在手机端允许访问照片位置信息");
        }
    }

    private String digest(Uri uri) throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        try (InputStream in = original(uri)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) sha.update(buf, 0, n);
        }
        return Link.hex(sha.digest());
    }

    void download(Link link, int req, String id) throws Exception {
        Uri uri = lookup(id, true);
        int size = Integer.parseInt(id.substring(id.lastIndexOf('/') + 1));
        if (size <= 0 || size > 128 * 1024 * 1024) throw new IOException("原图超出大小限制");
        String hash = digest(uri);
        try (InputStream in = original(uri)) {
            link.binary(req, in, size, hash);
        }
    }

    ArrayList<Uri> forTrash(JSONArray records) throws Exception {
        if (records.length() < 1 || records.length() > 1000) throw new IOException("无效的照片数量");
        ArrayList<Uri> uris = new ArrayList<>();
        for (int i = 0; i < records.length(); i++) {
            JSONObject record = records.getJSONObject(i);
            Uri uri = lookup(record.getString("id"), true);
            if (record.has("sha256") && !digest(uri).equals(record.getString("sha256")))
                throw new IOException("原图已变化，已取消删除");
            uris.add(uri);
        }
        return uris;
    }
}
