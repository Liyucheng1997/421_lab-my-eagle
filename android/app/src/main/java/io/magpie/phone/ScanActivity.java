package io.magpie.phone;

import android.app.Activity;
import android.content.Intent;
import android.graphics.*;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.*;
import android.widget.*;
import com.google.zxing.*;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

@SuppressWarnings("deprecation")
public class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private Camera camera;

    static String decode(Bitmap bitmap) throws ReaderException {
        int w = bitmap.getWidth(), h = bitmap.getHeight();
        int[] pixels = new int[w * h];
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h);
        return read(new RGBLuminanceSource(w, h, pixels));
    }
    private static String read(LuminanceSource source) throws ReaderException {
        return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout layout = new FrameLayout(this);
        SurfaceView preview = new SurfaceView(this);
        layout.addView(preview);
        TextView label = new TextView(this);
        label.setGravity(Gravity.CENTER);
        label.setBackgroundColor(0x99000000);
        label.setTextColor(Color.WHITE);
        label.setTextSize(17);
        label.setPadding(20, 70, 20, 50);
        label.setText("将电脑上的二维码对准屏幕中央");
        layout.addView(label, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        setContentView(layout);
        preview.getHolder().addCallback(this);
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        try {
            camera = Camera.open();
            Camera.Parameters params = camera.getParameters();
            if (params.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            camera.setParameters(params);
            camera.setDisplayOrientation(90);
            camera.setPreviewDisplay(holder);
            camera.startPreview();
            sample();
        } catch (Exception e) {
            Toast.makeText(this, "相机不可用，请从图片识别配对码", Toast.LENGTH_LONG).show();
            finish();
        }
    }
    private void sample() {
        if (camera == null) return;
        camera.setOneShotPreviewCallback((data, cam) -> {
            try {
                Camera.Size size = cam.getParameters().getPreviewSize();
                String code = read(new PlanarYUVLuminanceSource(data, size.width, size.height, 0, 0, size.width, size.height, false));
                setResult(RESULT_OK, new Intent().putExtra("code", code));
                finish();
            } catch (Exception e) { getWindow().getDecorView().postDelayed(this::sample, 160); }
        });
    }
    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}
    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        if (camera != null) {
            camera.stopPreview();
            camera.release();
            camera = null;
        }
    }
}
