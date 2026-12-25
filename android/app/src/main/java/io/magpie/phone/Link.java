package io.magpie.phone;

import android.os.Build;
import org.json.*;
import javax.net.ssl.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.*;

final class Link extends Thread {
    private final JSONObject pairing;
    private volatile Socket socket;
    volatile boolean stopped;
    private DataOutputStream out;
    volatile boolean connected;
    boolean wantsVideo; // the computer is new enough for videos and progress messages
    private long lastProgress;

    Link(JSONObject pairing) {
        this.pairing = pairing;
    }

    static String hex(byte[] data) {
        StringBuilder text = new StringBuilder();
        for (byte b : data) text.append(String.format(java.util.Locale.US, "%02x", b & 255));
        return text.toString();
    }

    // Only the certificate fingerprint obtained from the computer's QR is trusted.
    private SSLSocket connect() throws Exception {
        String pin = pairing.getString("pin");
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] c, String type) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] c, String type) throws CertificateException {
                try {
                    if (c.length == 0 || !pin.equals(hex(MessageDigest.getInstance("SHA-256").digest(c[0].getEncoded()))))
                        throw new CertificateException("电脑身份不匹配");
                } catch (NoSuchAlgorithmException e) { throw new CertificateException(e); }
            }
        }}, null);
        SSLSocket tls = (SSLSocket) context.getSocketFactory().createSocket();
        socket = tls;
        if (stopped) throw new IOException();
        tls.connect(new InetSocketAddress(pairing.getString("host"), pairing.getInt("port")), 6000);
        tls.setSoTimeout(10000);
        tls.setTcpNoDelay(true);
        tls.startHandshake();
        return tls;
    }

    synchronized void send(JSONObject m) throws IOException {
        byte[] data = m.toString().getBytes(StandardCharsets.UTF_8);
        out.writeInt(data.length);
        out.write(data);
        out.flush();
    }

    synchronized void binary(int req, InputStream in, int length, String hash) throws Exception {
        try {
            send(new JSONObject().put("req", req).put("bytes", length).put("sha256", hash));
            byte[] buf = new byte[65536];
            for (int left = length; left > 0;) {
                int n = in.read(buf, 0, Math.min(buf.length, left));
                if (n < 0) throw new EOFException();
                out.write(buf, 0, n);
                left -= n;
            }
            out.flush();
        } catch (IOException e) {
            socket.close(); // Never append a JSON error to a partial image.
            throw e;
        }
    }

    private JSONObject read(DataInputStream in) throws Exception {
        int n = in.readInt();
        if (n <= 0 || n > 1024 * 1024) throw new IOException();
        byte[] bytes = new byte[n];
        in.readFully(bytes);
        return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
    }

    // Checking originals before a delete can take minutes; this keeps the computer from giving up.
    void progress(int req) throws Exception {
        long now = android.os.SystemClock.elapsedRealtime();
        if (!wantsVideo || now - lastProgress < 1000) return;
        lastProgress = now;
        send(new JSONObject().put("op", "progress").put("req", req).put("done", 0));
    }

    void count(int images, int videos, boolean limited) { Hub.count(this, images, videos, limited); }

    void closeLink() {
        stopped = true;
        interrupt();
        // Conscrypt can send a TLS close_notify on close(). Keep that off the UI thread.
        Socket current = socket;
        if (current != null && !current.isClosed()) {
            new Thread(() -> {
                try { current.close(); } catch (IOException ignored) {}
            }, "Magpie-close").start();
        }
    }

    @Override public void run() {
        try (SSLSocket tls = connect()) {
            out = new DataOutputStream(new BufferedOutputStream(tls.getOutputStream()));
            DataInputStream in = new DataInputStream(new BufferedInputStream(tls.getInputStream()));
            send(new JSONObject().put("op", "hello").put("v", 1).put("platform", "android")
                    .put("name", Build.MODEL).put("trash", Gallery.CAN_TRASH).put("permanent", Gallery.PERMANENT).put("video", true)
                    .put("token", pairing.optString("token")).put("key", pairing.optString("key")));
            JSONObject welcome = read(in);
            if (!"welcome".equals(welcome.optString("op"))) throw new IOException();
            pairing.remove("token");
            pairing.put("key", welcome.getString("key"));
            wantsVideo = welcome.optBoolean("video");
            connected = true;
            Hub.online(this, pairing.toString(), welcome.optString("name"));
            tls.setSoTimeout(60000);
            Gallery gallery = new Gallery(Hub.app.getContentResolver());
            while (!stopped) {
                JSONObject m = read(in);
                int req = m.optInt("req");
                String op = m.getString("op");
                try {
                    switch (op) {
                        case "ping": send(new JSONObject().put("op", "pong")); break;
                        case "list": gallery.list(this, Hub.limited()); break;
                        case "thumb":
                        case "preview":
                            byte[] jpeg = gallery.preview(m.getString("id"), op.equals("thumb") ? 384 : 2048);
                            binary(req, new ByteArrayInputStream(jpeg), jpeg.length, null);
                            break;
                        case "original": gallery.download(this, req, m.getString("id")); break;
                        case "chunk": gallery.chunk(this, req, m.getString("id"), m.getLong("at"), m.getInt("length")); break;
                        case "trash": Hub.trash(this, req, gallery.forTrash(m.getJSONArray("items"), this, req)); break;
                        default: throw new IOException("不支持此操作");
                    }
                } catch (Exception e) {
                    send(new JSONObject().put("op", req == 0 ? "error" : "reply").put("req", req)
                            .put("error", e instanceof IOException ? String.valueOf(e.getMessage()) : "请检查手机相册权限或刷新重试"));
                }
            }
        } catch (Exception e) {
            if (!stopped) Hub.offline(this, connected || pairing.has("key"));
        } finally {
            closeLink();
        }
    }
}
