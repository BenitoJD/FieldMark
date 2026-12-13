package com.gracewood.industry.dualcam;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Camera2 implementation behind the DualCamera Capacitor plugin.
 *
 * Two real strategies:
 *
 *  CONCURRENT  API 30+ devices that advertise a front+back pair in
 *              CameraManager#getConcurrentCameraIds(). Both cameras are opened
 *              first, then both sessions are configured, then both shutters are
 *              triggered back-to-back.
 *
 *  SEQUENTIAL  Everything else (and the fallback if a concurrent session cannot
 *              be configured): open the front camera, grab a frame, close it,
 *              then open the rear camera and grab a frame. This is always
 *              available and still gives HR both photos plus the real gap.
 *
 * The class deliberately does no preview: the WebView already shows the front
 * preview, and the plugin releases it before opening Camera2. Keeping the
 * native side capture-only removes the need to composite SurfaceViews with the
 * WebView.
 *
 * Requires android.permission.CAMERA (checked by the plugin before calling).
 */
public final class DualCameraCapture {

    private static final long OPEN_TIMEOUT_MS = 5000L;
    private static final long CONFIG_TIMEOUT_MS = 6000L;
    private static final long IMAGE_TIMEOUT_MS = 8000L;
    private static final long RELEASE_SETTLE_MS = 180L;

    private DualCameraCapture() {}

    public static final class Shot {
        public byte[] bytes;
        public int width;
        public int height;
        public long capturedAtMs;
    }

    public static final class PairResult {
        public String mode = "SINGLE";
        public Shot front;
        public Shot rear;
        public long skewMs;
        public boolean concurrentSupported;
        public int apiLevel;
        public final List<String> warnings = new ArrayList<>();
    }

    /** One capture: open camera + configure session + fire shutter + read JPEG. */
    public static Shot captureSingle(
            Context context,
            Activity activity,
            String cameraId,
            int maxDimension,
            int quality,
            boolean mirrorFront,
            List<String> warnings
    ) throws Exception {
        CameraManager manager = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
        if (manager == null) throw new Exception("Camera service is unavailable");

        HandlerThread thread = new HandlerThread("DualCamera-single");
        thread.start();
        Handler handler = new Handler(thread.getLooper());
        CameraDevice device = null;
        SessionCapture session = null;
        try {
            device = openCamera(manager, cameraId, handler);
            CameraCharacteristics characteristics = manager.getCameraCharacteristics(cameraId);
            int facing = facingOf(characteristics);
            session = new SessionCapture(
                    device,
                    characteristics,
                    handler,
                    activity,
                    facing,
                    maxDimension,
                    quality,
                    mirrorFront && facing == CameraCharacteristics.LENS_FACING_FRONT
            );
            session.prepare();
            session.trigger();
            byte[] jpeg = session.awaitImage();
            return processJpeg(jpeg, session.rotation, session.mirror, maxDimension, quality, session.triggerAtMs);
        } finally {
            if (session != null) session.close();
            else if (device != null) device.close();
            thread.quitSafely();
        }
    }

    public static PairResult capturePair(
            Context context,
            Activity activity,
            int maxDimension,
            int quality,
            boolean mirrorFront,
            String strategy
    ) throws Exception {
        CameraManager manager = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
        if (manager == null) throw new Exception("Camera service is unavailable");

        PairResult result = new PairResult();
        result.apiLevel = Build.VERSION.SDK_INT;
        int maxDim = clamp(maxDimension, 480, 2560);
        int jpegQuality = clamp(quality, 40, 95);

        String frontId = findCameraId(manager, CameraCharacteristics.LENS_FACING_FRONT);
        String backId = findCameraId(manager, CameraCharacteristics.LENS_FACING_BACK);
        if (frontId == null && backId == null) {
            throw new Exception("No cameras were found on this device");
        }
        // Identity always comes from the front camera. If the device has no
        // front camera, use the back camera rather than failing the punch.
        String identityId = frontId != null ? frontId : backId;
        boolean identityIsFront = frontId != null;

        // A device without a front camera has identityId == backId; falling into
        // the pair path would capture the SAME back camera twice and present an
        // environment photo as the attendance selfie.
        if ("single".equals(strategy) || backId == null || identityId == null || frontId == null) {
            result.front = captureSingleWithHandler(
                    manager, activity, identityId, maxDim, jpegQuality, mirrorFront && identityIsFront, result.warnings);
            result.mode = "SINGLE";
            result.skewMs = 0L;
            result.concurrentSupported = false;
            return result;
        }

        String[] concurrentPair = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !"sequential".equals(strategy)) {
            try {
                concurrentPair = findConcurrentPair(manager);
            } catch (Exception e) {
                result.warnings.add("Could not query concurrent camera ids: " + shortMessage(e));
            }
        }
        result.concurrentSupported = concurrentPair != null;

        if (concurrentPair != null && !"single".equals(strategy)) {
            try {
                captureConcurrent(
                        manager, activity, concurrentPair[0], concurrentPair[1],
                        maxDim, jpegQuality, mirrorFront, result);
                if (result.front != null && result.rear != null) {
                    result.mode = "CONCURRENT";
                    return result;
                }
                result.warnings.add("Concurrent capture returned an incomplete pair; retrying sequentially.");
            } catch (Exception e) {
                result.warnings.add("Simultaneous Camera2 capture failed (" + shortMessage(e) + "); retrying sequentially.");
            }
            result.front = null;
            result.rear = null;
        } else if ("concurrent".equals(strategy)) {
            result.warnings.add("This device does not advertise a concurrent front+back camera pair.");
        }

        // Sequential fallback: always available (and the only path below API 30).
        result.front = captureSingleWithHandler(
                manager, activity, identityId, maxDim, jpegQuality, mirrorFront && identityIsFront, result.warnings);
        Thread.sleep(RELEASE_SETTLE_MS);
        try {
            result.rear = captureSingleWithHandler(
                    manager, activity, backId, maxDim, jpegQuality, false, result.warnings);
            result.mode = "SEQUENTIAL";
            result.skewMs = Math.abs(result.rear.capturedAtMs - result.front.capturedAtMs);
        } catch (Exception e) {
            result.warnings.add("Rear camera capture failed: " + shortMessage(e));
            result.mode = "SINGLE";
            result.skewMs = 0L;
        }
        return result;
    }

    private static Shot captureSingleWithHandler(
            CameraManager manager,
            Activity activity,
            String cameraId,
            int maxDimension,
            int quality,
            boolean mirror,
            List<String> warnings
    ) throws Exception {
        HandlerThread thread = new HandlerThread("DualCamera-one");
        thread.start();
        Handler handler = new Handler(thread.getLooper());
        CameraDevice device = null;
        SessionCapture session = null;
        try {
            device = openCamera(manager, cameraId, handler);
            CameraCharacteristics characteristics = manager.getCameraCharacteristics(cameraId);
            int facing = facingOf(characteristics);
            session = new SessionCapture(
                    device, characteristics, handler, activity, facing,
                    maxDimension, quality, mirror && facing == CameraCharacteristics.LENS_FACING_FRONT);
            session.prepare();
            session.trigger();
            byte[] jpeg = session.awaitImage();
            return processJpeg(jpeg, session.rotation, session.mirror, maxDimension, quality, session.triggerAtMs);
        } catch (Exception e) {
            warnings.add("Camera " + cameraId + ": " + shortMessage(e));
            throw e;
        } finally {
            if (session != null) session.close();
            else if (device != null) device.close();
            thread.quitSafely();
        }
    }

    /**
     * Both cameras are opened BEFORE any session is configured, as Camera2
     * requires for concurrent operation, then both shutters are fired from the
     * same handler tick.
     */
    private static void captureConcurrent(
            CameraManager manager,
            Activity activity,
            String frontId,
            String backId,
            int maxDimension,
            int quality,
            boolean mirrorFront,
            PairResult result
    ) throws Exception {
        HandlerThread thread = new HandlerThread("DualCamera-concurrent");
        thread.start();
        Handler handler = new Handler(thread.getLooper());

        CameraDevice frontDevice = null;
        CameraDevice backDevice = null;
        SessionCapture front = null;
        SessionCapture back = null;
        try {
            frontDevice = openCamera(manager, frontId, handler);
            backDevice = openCamera(manager, backId, handler);

            CameraCharacteristics frontChars = manager.getCameraCharacteristics(frontId);
            CameraCharacteristics backChars = manager.getCameraCharacteristics(backId);
            front = new SessionCapture(
                    frontDevice, frontChars, handler, activity,
                    CameraCharacteristics.LENS_FACING_FRONT,
                    maxDimension, quality, mirrorFront);
            back = new SessionCapture(
                    backDevice, backChars, handler, activity,
                    CameraCharacteristics.LENS_FACING_BACK,
                    maxDimension, quality, false);

            front.prepare();
            back.prepare();

            long frontTriggeredAt = System.currentTimeMillis();
            front.trigger();
            long backTriggeredAt = System.currentTimeMillis();
            back.trigger();

            byte[] frontJpeg = front.awaitImage();
            byte[] backJpeg = back.awaitImage();

            result.front = processJpeg(frontJpeg, front.rotation, front.mirror, maxDimension, quality, front.triggerAtMs);
            result.rear = processJpeg(backJpeg, back.rotation, back.mirror, maxDimension, quality, back.triggerAtMs);
            result.skewMs = Math.abs(backTriggeredAt - frontTriggeredAt);
            if (result.skewMs > 250L) {
                result.warnings.add("The two shutters fired " + result.skewMs + " ms apart.");
            }
        } finally {
            if (front != null) front.close();
            if (back != null) back.close();
            if (frontDevice != null) {
                try { frontDevice.close(); } catch (Exception ignored) {}
            }
            if (backDevice != null) {
                try { backDevice.close(); } catch (Exception ignored) {}
            }
            thread.quitSafely();
        }
    }

    // ── capability reporting ─────────────────────────────────────────────────

    public static JSONObject getCapabilities(Context context) throws Exception {
        CameraManager manager = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
        if (manager == null) throw new Exception("Camera service is unavailable");

        JSONObject out = new JSONObject();
        out.put("available", true);
        out.put("apiLevel", Build.VERSION.SDK_INT);
        out.put("manufacturer", Build.MANUFACTURER);
        out.put("model", Build.MODEL);

        JSONArray cameras = new JSONArray();
        boolean hasFront = false;
        boolean hasBack = false;
        String[] ids = manager.getCameraIdList();
        for (String id : ids) {
            try {
                CameraCharacteristics characteristics = manager.getCameraCharacteristics(id);
                int facing = facingOf(characteristics);
                JSONObject camera = new JSONObject();
                camera.put("id", id);
                camera.put("facing", facingName(facing));
                hasFront = hasFront || facing == CameraCharacteristics.LENS_FACING_FRONT;
                hasBack = hasBack || facing == CameraCharacteristics.LENS_FACING_BACK;
                Integer sensor = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION);
                if (sensor != null) camera.put("sensorOrientation", sensor.intValue());
                StreamConfigurationMap map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                if (map != null) {
                    Size[] sizes = map.getOutputSizes(ImageFormat.JPEG);
                    if (sizes != null && sizes.length > 0) {
                        Size largest = sizes[0];
                        for (Size size : sizes) {
                            if ((long) size.getWidth() * size.getHeight() > (long) largest.getWidth() * largest.getHeight()) {
                                largest = size;
                            }
                        }
                        camera.put("maxJpeg", largest.getWidth() + "x" + largest.getHeight());
                    }
                }
                cameras.put(camera);
            } catch (Exception ignored) {
                // A camera can disappear between list and query; skip it.
            }
        }
        out.put("cameras", cameras);
        out.put("hasFront", hasFront);
        out.put("hasBack", hasBack);

        JSONArray pairs = new JSONArray();
        boolean concurrent = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Set<Set<String>> combinations = manager.getConcurrentCameraIds();
                for (Set<String> combination : combinations) {
                    JSONArray pair = new JSONArray();
                    boolean front = false;
                    boolean back = false;
                    for (String id : combination) {
                        pair.put(id);
                        int facing = facingOf(manager.getCameraCharacteristics(id));
                        front = front || facing == CameraCharacteristics.LENS_FACING_FRONT;
                        back = back || facing == CameraCharacteristics.LENS_FACING_BACK;
                    }
                    pairs.put(pair);
                    if (front && back) concurrent = true;
                }
            } catch (Exception ignored) {
                // Some devices throw when a camera is in use; report no pairs.
            }
        }
        out.put("concurrentPairs", pairs);
        out.put("concurrentSupported", concurrent);
        return out;
    }

    private static String[] findConcurrentPair(CameraManager manager) throws CameraAccessException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null;
        String preferredFront = findCameraId(manager, CameraCharacteristics.LENS_FACING_FRONT);
        String preferredBack = findCameraId(manager, CameraCharacteristics.LENS_FACING_BACK);
        String[] fallback = null;
        Set<Set<String>> combinations = manager.getConcurrentCameraIds();
        for (Set<String> combination : combinations) {
            String front = null;
            String back = null;
            for (String id : combination) {
                Integer facing = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                if (facing == null) continue;
                if (facing == CameraCharacteristics.LENS_FACING_FRONT && front == null) front = id;
                if (facing == CameraCharacteristics.LENS_FACING_BACK && back == null) back = id;
            }
            if (front != null && back != null) {
                if (front.equals(preferredFront) && back.equals(preferredBack)) {
                    return new String[] { front, back };
                }
                if (fallback == null) fallback = new String[] { front, back };
            }
        }
        return fallback;
    }

    private static String findCameraId(CameraManager manager, int facing) throws CameraAccessException {
        for (String id : manager.getCameraIdList()) {
            try {
                Integer value = manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                if (value != null && value == facing) return id;
            } catch (Exception ignored) {
                // skip unavailable camera
            }
        }
        return null;
    }

    private static int facingOf(CameraCharacteristics characteristics) {
        Integer facing = characteristics.get(CameraCharacteristics.LENS_FACING);
        return facing == null ? CameraCharacteristics.LENS_FACING_FRONT : facing;
    }

    private static String facingName(int facing) {
        if (facing == CameraCharacteristics.LENS_FACING_FRONT) return "front";
        if (facing == CameraCharacteristics.LENS_FACING_BACK) return "back";
        if (facing == CameraCharacteristics.LENS_FACING_EXTERNAL) return "external";
        return "unknown";
    }

    // ── Camera2 plumbing ─────────────────────────────────────────────────────

    private static CameraDevice openCamera(CameraManager manager, String cameraId, Handler handler) throws Exception {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<CameraDevice> opened = new AtomicReference<>();
        final AtomicReference<String> error = new AtomicReference<>();

        manager.openCamera(cameraId, new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice camera) {
                opened.set(camera);
                latch.countDown();
            }

            @Override
            public void onDisconnected(CameraDevice camera) {
                try { camera.close(); } catch (Exception ignored) {}
                error.set("Camera " + cameraId + " was disconnected");
                latch.countDown();
            }

            @Override
            public void onError(CameraDevice camera, int code) {
                try { camera.close(); } catch (Exception ignored) {}
                error.set("Camera " + cameraId + " error " + code + " (" + cameraErrorName(code) + ")");
                latch.countDown();
            }
        }, handler);

        if (!latch.await(OPEN_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            throw new Exception("Timed out opening camera " + cameraId);
        }
        CameraDevice device = opened.get();
        if (device == null) {
            throw new Exception(error.get() != null ? error.get() : "Could not open camera " + cameraId);
        }
        return device;
    }

    private static final class SessionCapture {
        private final CameraDevice device;
        private final CameraCharacteristics characteristics;
        private final Handler handler;
        private final Activity activity;
        private final int facing;
        private final int maxDimension;
        private final int quality;
        final boolean mirror;
        int rotation;

        private ImageReader reader;
        private CameraCaptureSession session;
        private Size size;
        private volatile byte[] imageBytes;
        private volatile boolean configFailed;
        private volatile boolean cancelled;
        private CountDownLatch imageLatch;
        long triggerAtMs;

        SessionCapture(
                CameraDevice device,
                CameraCharacteristics characteristics,
                Handler handler,
                Activity activity,
                int facing,
                int maxDimension,
                int quality,
                boolean mirror
        ) {
            this.device = device;
            this.characteristics = characteristics;
            this.handler = handler;
            this.activity = activity;
            this.facing = facing;
            this.maxDimension = maxDimension;
            this.quality = quality;
            this.mirror = mirror;
            this.rotation = computeJpegRotation(activity, characteristics, facing);
        }

        void prepare() throws Exception {
            StreamConfigurationMap map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map == null) throw new Exception("Camera stream configuration is unavailable");
            Size[] jpegSizes = map.getOutputSizes(ImageFormat.JPEG);
            if (jpegSizes == null || jpegSizes.length == 0) {
                throw new Exception("Camera does not expose JPEG output");
            }
            List<Size> candidates = chooseSizes(jpegSizes);

            cancelled = false;
            Exception last = null;
            for (Size candidate : candidates) {
                try {
                    prepareWithSize(candidate);
                    this.size = candidate;
                    return;
                } catch (Exception e) {
                    cancelled = true;
                    last = e;
                    closeSessionAndReader();
                }
            }
            throw last != null ? last : new Exception("Could not configure the camera session");
        }

        private void prepareWithSize(Size candidate) throws Exception {
            cancelled = false;
            reader = ImageReader.newInstance(candidate.getWidth(), candidate.getHeight(), ImageFormat.JPEG, 2);
            final CountDownLatch configured = new CountDownLatch(1);
            configFailed = false;
            reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
                @Override
                public void onImageAvailable(ImageReader imageReader) {
                    Image image = null;
                    try {
                        image = imageReader.acquireNextImage();
                        if (image == null) return;
                        ByteBuffer buffer = image.getPlanes()[0].getBuffer();
                        byte[] bytes = new byte[buffer.remaining()];
                        buffer.get(bytes);
                        imageBytes = bytes;
                    } catch (Exception ignored) {
                        imageBytes = null;
                    } finally {
                        if (image != null) image.close();
                        CountDownLatch latch = imageLatch;
                        if (latch != null) latch.countDown();
                    }
                }
            }, handler);

            device.createCaptureSession(
                    Collections.singletonList(reader.getSurface()),
                    new CameraCaptureSession.StateCallback() {
                        @Override
                        public void onConfigured(CameraCaptureSession configuredSession) {
                            // A timeout, a retry with a smaller size, or close() may
                            // have happened while the HAL was configuring. Never adopt
                            // a late session onto a discarded helper.
                            if (cancelled || configured.getCount() == 0) {
                                try { configuredSession.close(); } catch (Exception ignored) {}
                                return;
                            }
                            session = configuredSession;
                            configured.countDown();
                        }

                        @Override
                        public void onConfigureFailed(CameraCaptureSession failedSession) {
                            configFailed = true;
                            configured.countDown();
                        }
                    },
                    handler
            );

            if (!configured.await(CONFIG_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                throw new Exception("Timed out configuring camera session");
            }
            if (configFailed || session == null) {
                throw new Exception("Camera rejected the " + candidate.getWidth() + "x" + candidate.getHeight() + " session");
            }
        }

        void trigger() throws Exception {
            if (session == null) throw new Exception("Camera session is not configured");
            CaptureRequest.Builder builder = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            builder.addTarget(reader.getSurface());
            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            builder.set(CaptureRequest.CONTROL_CAPTURE_INTENT, CaptureRequest.CONTROL_CAPTURE_INTENT_STILL_CAPTURE);
            // Deliberately DO NOT set JPEG_ORIENTATION. The Camera2 contract lets
            // the HAL either write an EXIF rotation (pixels unrotated) or
            // physically rotate the JPEG pixels (no EXIF). This plugin applies
            // the sensor/device rotation itself in processJpeg(), so setting the
            // request key as well would double-rotate on HALs that rotate data.
            builder.set(CaptureRequest.JPEG_QUALITY, (byte) 92);
            int[] afModes = characteristics.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            if (afModes != null) {
                for (int mode : afModes) {
                    if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) {
                        builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                        break;
                    }
                }
            }

            imageLatch = new CountDownLatch(1);
            imageBytes = null;
            triggerAtMs = System.currentTimeMillis();
            session.capture(builder.build(), null, handler);
        }

        byte[] awaitImage() throws Exception {
            CountDownLatch latch = imageLatch;
            if (latch == null) throw new Exception("Capture was not triggered");
            if (!latch.await(IMAGE_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                throw new Exception("Timed out waiting for the camera image");
            }
            byte[] bytes = imageBytes;
            if (bytes == null || bytes.length == 0) {
                throw new Exception("Camera returned an empty image");
            }
            return bytes;
        }

        void close() {
            cancelled = true;
            try { if (session != null) session.close(); } catch (Exception ignored) {}
            session = null;
            closeSessionAndReader();
            try { device.close(); } catch (Exception ignored) {}
        }

        private void closeSessionAndReader() {
            cancelled = true;
            try { if (session != null) session.close(); } catch (Exception ignored) {}
            session = null;
            try { if (reader != null) reader.close(); } catch (Exception ignored) {}
            reader = null;
        }
    }

    private static List<Size> chooseSizes(Size[] sizes) {
        List<Size> sorted = new ArrayList<>(Arrays.asList(sizes));
        Collections.sort(sorted, new Comparator<Size>() {
            @Override
            public int compare(Size a, Size b) {
                long areaA = (long) a.getWidth() * a.getHeight();
                long areaB = (long) b.getWidth() * b.getHeight();
                return Long.compare(areaB, areaA);
            }
        });
        Size preferred = null;
        for (Size size : sorted) {
            if (Math.max(size.getWidth(), size.getHeight()) <= 1920) {
                preferred = size;
                break;
            }
        }
        if (preferred == null) preferred = sorted.get(sorted.size() - 1);
        Size smallest = sorted.get(sorted.size() - 1);
        List<Size> candidates = new ArrayList<>();
        candidates.add(preferred);
        if (!preferred.equals(smallest)) candidates.add(smallest);
        return candidates;
    }

    private static Shot processJpeg(
            byte[] jpeg,
            int rotation,
            boolean mirror,
            int maxDimension,
            int quality,
            long capturedAtMs
    ) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw new Exception("Camera returned an undecodable image");
        }
        int sample = 1;
        int longest = Math.max(bounds.outWidth, bounds.outHeight);
        while (longest / (sample * 2) >= maxDimension) {
            sample *= 2;
        }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = sample;
        Bitmap decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, options);
        if (decoded == null) throw new Exception("Camera returned an undecodable image");

        Bitmap moved = decoded;
        if (rotation != 0) {
            Matrix matrix = new Matrix();
            matrix.postRotate(rotation);
            moved = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), matrix, true);
            if (moved != decoded) decoded.recycle();
        }
        Bitmap oriented = moved;
        if (mirror) {
            Matrix matrix = new Matrix();
            matrix.postScale(-1f, 1f);
            oriented = Bitmap.createBitmap(moved, 0, 0, moved.getWidth(), moved.getHeight(), matrix, true);
            if (oriented != moved) moved.recycle();
        }

        int width = oriented.getWidth();
        int height = oriented.getHeight();
        float scale = Math.min(1f, maxDimension / (float) Math.max(width, height));
        int outWidth = Math.max(1, Math.round(width * scale));
        int outHeight = Math.max(1, Math.round(height * scale));
        Bitmap scaled = (outWidth == width && outHeight == height)
                ? oriented
                : Bitmap.createScaledBitmap(oriented, outWidth, outHeight, true);
        if (scaled != oriented) oriented.recycle();

        ByteArrayOutputStream output = new ByteArrayOutputStream();
        scaled.compress(Bitmap.CompressFormat.JPEG, clamp(quality, 40, 95), output);
        Shot shot = new Shot();
        shot.bytes = output.toByteArray();
        shot.width = scaled.getWidth();
        shot.height = scaled.getHeight();
        shot.capturedAtMs = capturedAtMs;
        scaled.recycle();

        if (shot.bytes.length == 0) throw new Exception("Camera produced an empty JPEG");
        return shot;
    }

    /** Android 7 / 8 rotation mapping, matching the platform's JPEG orientation convention. */
    @SuppressWarnings("deprecation")
    private static int computeJpegRotation(Activity activity, CameraCharacteristics characteristics, int facing) {
        Integer sensor = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION);
        int sensorOrientation = sensor == null ? 0 : sensor;
        int deviceDegrees = 0;
        if (activity != null) {
            try {
                int rotation = activity.getWindowManager().getDefaultDisplay().getRotation();
                switch (rotation) {
                    case Surface.ROTATION_90: deviceDegrees = 90; break;
                    case Surface.ROTATION_180: deviceDegrees = 180; break;
                    case Surface.ROTATION_270: deviceDegrees = 270; break;
                    default: deviceDegrees = 0; break;
                }
            } catch (Exception ignored) {
                deviceDegrees = 0;
            }
        }
        int sign = facing == CameraCharacteristics.LENS_FACING_FRONT ? -1 : 1;
        return (sensorOrientation + deviceDegrees * sign + 360) % 360;
    }

    private static String cameraErrorName(int code) {
        switch (code) {
            case CameraDevice.StateCallback.ERROR_CAMERA_IN_USE: return "in use";
            case CameraDevice.StateCallback.ERROR_MAX_CAMERAS_IN_USE: return "too many cameras";
            case CameraDevice.StateCallback.ERROR_CAMERA_DISABLED: return "disabled";
            case CameraDevice.StateCallback.ERROR_CAMERA_DEVICE: return "device error";
            case CameraDevice.StateCallback.ERROR_CAMERA_SERVICE: return "service error";
            default: return "unknown";
        }
    }

    private static String shortMessage(Exception e) {
        String message = e.getMessage();
        return message == null || message.isEmpty() ? e.getClass().getSimpleName() : message;
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }
}
