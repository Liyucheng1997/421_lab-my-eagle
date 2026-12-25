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
    private static final Uri VIDEOS = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
    private static final int CHUNK = 4 * 1024 * 1024;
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
        link.send(new JSONObject().put("op", "begin").put("limited", limited));
        int images = list(link, IMAGES, false);
        // Older computers would take a video for a broken photo, so they are not told about any.
        int videos = link.wantsVideo ? list(link, VIDEOS, true) : 0;
        link.send(new JSONObject().put("op", "end"));
        link.count(images, videos, limited);
    }

    private int list(Link link, Uri collection, boolean video) throws Exception {
        int total = 0;
        try (Cursor c = resolver.query(collection, FIELDS, VISIBLE, null,
                "date_added DESC, _id DESC")) {
            if (c == null) throw new IOException("请检查相册权限");
            JSONArray page = new JSONArray();
            while (c.moveToNext()) {
                // The computer tells videos by these extensions; an empty one is still being recorded.
                if (video && (c.getLong(3) <= 0 || !Objects.toString(c.getString(2), "").matches("(?i).+\\.(mp4|m4v|mov|3gp|mkv|webm)"))) continue;
                String id = key(c), volume = c.getString(5);
                photos.put(id, ContentUris.withAppendedId(video ? MediaStore.Video.Media.getContentUri(volume)
                        : MediaStore.Images.Media.getContentUri(volume), c.getLong(0)));
                total++;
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
        }
        return total;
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

    // One piece of a video. The computer asks for them in order, so a video of any size needs no
    // memory here, and thumbnails and pings get their turn in between.
    void chunk(Link link, int req, String id, long at, int length) throws Exception {
        Uri uri = lookup(id, true);
        long size = Long.parseLong(id.substring(id.lastIndexOf('/') + 1));
        if (length < 1 || length > CHUNK || at < 0 || at > size - length) throw new IOException("无效的读取范围");
        byte[] data = new byte[length];
        try (InputStream in = original(uri)) {
            for (long left = at; left > 0;) { // a seek: these streams are files
                long n = in.skip(left);
                if (n <= 0) throw new IOException("视频已变动，请刷新");
                left -= n;
            }
            for (int n, got = 0; got < length; got += n)
                if ((n = in.read(data, got, length - got)) < 0) throw new IOException("视频已变动，请刷新");
        }
        String hash = Link.hex(MessageDigest.getInstance("SHA-256").digest(data));
        link.binary(req, new ByteArrayInputStream(data), length, hash);
    }

    private String digest(Uri uri, Link link, int req) throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        try (InputStream in = original(uri)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) {
                sha.update(buf, 0, n);
                if (link != null) link.progress(req);
            }
        }
        return Link.hex(sha.digest());
    }

    void download(Link link, int req, String id) throws Exception {
        Uri uri = lookup(id, true);
        int size = Integer.parseInt(id.substring(id.lastIndexOf('/') + 1));
        if (size <= 0 || size > 128 * 1024 * 1024) throw new IOException("原图超出大小限制");
        String hash = digest(uri, null, 0);
        try (InputStream in = original(uri)) {
            link.binary(req, in, size, hash);
        }
    }

    ArrayList<Uri> forTrash(JSONArray records, Link link, int req) throws Exception {
        if (records.length() < 1 || records.length() > 1000) throw new IOException("无效的照片数量");
        ArrayList<Uri> uris = new ArrayList<>();
        for (int i = 0; i < records.length(); i++) {
            JSONObject record = records.getJSONObject(i);
            Uri uri = lookup(record.getString("id"), true);
            if (record.has("sha256") && !digest(uri, link, req).equals(record.getString("sha256")))
                throw new IOException("原图已变化，已取消删除");
            uris.add(uri);
        }
        return uris;
    }
}
