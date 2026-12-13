package com.gracewood.industry.updates;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * In-app updater for the sideloaded Android build.
 *
 * JS surface:
 *   getInfo()                       -> { versionCode, versionName, packageName, canInstall }
 *   check({ manifestUrl })          -> getInfo() + { manifest } (raw /api/app/release JSON)
 *   download({ url, sha256, size, fileName })
 *                                   -> { path, bytes }; emits "downloadProgress"
 *   install({ path })               -> { launched } after handing the APK to the
 *                                      system installer (the OS always shows a
 *                                      confirmation dialog — Android does not
 *                                      allow silent self-updates)
 *   cancelDownload()
 *   openInstallSettings()           -> "Install unknown apps" screen
 *
 * Security: only https URLs (http is tolerated in debuggable builds only), the
 * APK is streamed to app-private storage, its SHA-256 is checked against the
 * manifest before it is written to disk, and install() refuses any file outside
 * the app's own updates directory. The installer session is scoped to this
 * package, so a tampered APK cannot replace another app.
 *
 * Threading: Capacitor dispatches every plugin call on one shared background
 * thread. A 12 MB download there would stall the camera/geolocation plugins,
 * so all network and disk work runs on a private executor.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String TAG = "AppUpdater";
    private static final String UPDATES_DIR = "updates";
    private static final String ACTION_INSTALL_RESULT =
            "com.gracewood.industry.updates.INSTALL_RESULT";
    private static final String SIGNATURE_MISMATCH_MESSAGE =
            "Android rejected this update because it is signed with a different key than the "
                    + "installed app. Uninstall this app once, then install the latest APK from "
                    + "the website.";

    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final long MAX_APK_BYTES = 200L * 1024L * 1024L;
    private static final long PROGRESS_STEP_BYTES = 512L * 1024L;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private volatile boolean cancelRequested = false;
    private volatile HttpURLConnection activeConnection = null;
    private volatile PluginCall installCall = null;
    private boolean receiverRegistered = false;

    private final BroadcastReceiver installReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || !ACTION_INSTALL_RESULT.equals(intent.getAction())) return;

            int status = intent.getIntExtra(
                    PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            PluginCall call = installCall;
            installCall = null;

            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirmation = readConfirmationIntent(intent);
                if (confirmation != null) {
                    try {
                        Activity activity = getActivity();
                        if (activity != null) {
                            activity.startActivity(confirmation);
                        } else {
                            confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            getContext().startActivity(confirmation);
                        }
                    } catch (Exception error) {
                        Log.w(TAG, "Could not open the install confirmation screen", error);
                    }
                }
                // The system installer is now in front of the user. Resolve so
                // JS is not left waiting; the install itself continues natively.
                if (call != null) {
                    JSObject result = new JSObject();
                    result.put("launched", true);
                    call.resolve(result);
                }
                return;
            }

            JSObject event = new JSObject();
            event.put("status", status);
            event.put("message", message == null ? "" : message);
            notifyListeners("installStatus", event);

            if (call == null) return;
            if (status == PackageInstaller.STATUS_SUCCESS) {
                JSObject result = new JSObject();
                result.put("launched", true);
                call.resolve(result);
            } else {
                call.reject(
                        "Install failed: " + (message == null ? "status " + status : message),
                        "INSTALL_FAILED");
            }
        }
    };

    @SuppressWarnings("deprecation")
    private Intent readConfirmationIntent(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    @Override
    public void load() {
        super.load();
        registerInstallReceiver();
    }

    @Override
    protected void handleOnDestroy() {
        cancelRequested = true;
        HttpURLConnection connection = activeConnection;
        if (connection != null) {
            try {
                connection.disconnect();
            } catch (Exception ignored) {
                // best effort
            }
        }
        if (receiverRegistered) {
            try {
                getContext().unregisterReceiver(installReceiver);
            } catch (Exception ignored) {
                // already gone
            }
            receiverRegistered = false;
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private void registerInstallReceiver() {
        if (receiverRegistered) return;
        IntentFilter filter = new IntentFilter(ACTION_INSTALL_RESULT);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                // The result PendingIntent is created by this app, so the
                // broadcast carries our own identity and NOT_EXPORTED is safe.
                getContext().registerReceiver(installReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(installReceiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception error) {
            Log.w(TAG, "Could not register the install-result receiver", error);
        }
    }

    // ── info / check ────────────────────────────────────────────────────────

    @PluginMethod
    public void getInfo(PluginCall call) {
        try {
            call.resolve(buildInfo());
        } catch (Exception error) {
            call.reject("Could not read the installed version: " + error.getMessage(), "INFO_FAILED", error);
        }
    }

    @PluginMethod
    public void check(PluginCall call) {
        final String manifestUrl = call.getString("manifestUrl");
        if (manifestUrl == null || manifestUrl.trim().isEmpty()) {
            call.reject("manifestUrl is required", "INVALID_URL");
            return;
        }

        executor.execute(() -> {
            try {
                URL url = new URL(manifestUrl.trim());
                requireAllowedScheme(url);
                String body = httpGet(url, 128 * 1024);
                JSONObject manifest = new JSONObject(body);

                JSObject result = buildInfo();
                result.put("manifest", manifest);
                call.resolve(result);
            } catch (Exception error) {
                call.reject(
                        "Could not check for updates: " + describe(error), "CHECK_FAILED", error);
            }
        });
    }

    private JSObject buildInfo() throws PackageManager.NameNotFoundException {
        PackageManager manager = getContext().getPackageManager();
        String packageName = getContext().getPackageName();
        PackageInfo info = manager.getPackageInfo(packageName, 0);
        long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? info.getLongVersionCode()
                : info.versionCode;

        JSObject result = new JSObject();
        result.put("versionCode", versionCode);
        result.put("versionName", info.versionName == null ? "" : info.versionName);
        result.put("packageName", packageName);
        result.put("canInstall", canInstallPackages());
        return result;
    }

    private boolean canInstallPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    // ── download ────────────────────────────────────────────────────────────

    @PluginMethod
    public void download(PluginCall call) {
        final String urlString = call.getString("url");
        final String expectedSha = normalizeSha(call.getString("sha256"));
        final Integer expectedSize = call.getInt("size");
        final String fileName = sanitizeFileName(call.getString("fileName", "update.apk"));

        if (urlString == null || urlString.trim().isEmpty()) {
            call.reject("url is required", "INVALID_URL");
            return;
        }
        if (expectedSha == null) {
            call.reject("sha256 must be 64 hex characters", "INVALID_CHECKSUM");
            return;
        }
        if (!downloading.compareAndSet(false, true)) {
            call.reject("An update is already downloading", "DOWNLOAD_BUSY");
            return;
        }

        final URL url;
        try {
            url = new URL(urlString.trim());
            requireAllowedScheme(url);
        } catch (Exception error) {
            downloading.set(false);
            call.reject("Invalid update URL: " + describe(error), "INVALID_URL", error);
            return;
        }

        cancelRequested = false;
        executor.execute(() -> {
            File part = null;
            File destination = null;
            HttpURLConnection connection = null;
            try {
                File dir = updatesDir();
                deleteOldApks(dir);

                destination = new File(dir, fileName);
                part = new File(dir, fileName + ".part");

                connection = (HttpURLConnection) url.openConnection();
                activeConnection = connection;
                connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
                connection.setReadTimeout(READ_TIMEOUT_MS);
                connection.setInstanceFollowRedirects(true);
                connection.setRequestProperty("Accept", "application/vnd.android.package-archive");
                connection.setRequestProperty("Cache-Control", "no-cache");

                int status = connection.getResponseCode();
                if (status != HttpURLConnection.HTTP_OK) {
                    throw new IOException("HTTP " + status);
                }

                long total = connection.getContentLengthLong();
                if (total > MAX_APK_BYTES) {
                    throw new IOException("Update package is larger than the 200 MB limit");
                }
                if (total > 0 && expectedSize != null && expectedSize > 0 && total != expectedSize) {
                    throw new IOException(
                            "Server reported " + total + " bytes but the release manifest expected " + expectedSize);
                }

                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                long written = 0;
                long lastReported = 0;

                try (InputStream input = new BufferedInputStream(connection.getInputStream());
                     FileOutputStream output = new FileOutputStream(part)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        if (cancelRequested) throw new IOException("Download cancelled");
                        output.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        written += read;
                        if (written > MAX_APK_BYTES) {
                            throw new IOException("Update package is larger than the 200 MB limit");
                        }
                        if (written - lastReported >= PROGRESS_STEP_BYTES) {
                            lastReported = written;
                            emitProgress(written, total);
                        }
                    }
                    output.flush();
                    output.getFD().sync();
                }

                if (expectedSize != null && expectedSize > 0 && written != expectedSize) {
                    throw new IOException("Downloaded " + written + " bytes, expected " + expectedSize);
                }

                String actualSha = toHex(digest.digest());
                if (!actualSha.equals(expectedSha)) {
                    throw new SecurityException(
                            "Checksum mismatch: the downloaded file is not the published build");
                }

                if (!part.renameTo(destination)) {
                    throw new IOException("Could not finalise the downloaded update");
                }
                part = null;

                emitProgress(written, total > 0 ? total : written);

                JSObject result = new JSObject();
                result.put("path", destination.getAbsolutePath());
                result.put("bytes", written);
                call.resolve(result);
            } catch (Exception error) {
                if (part != null) {
                    //noinspection ResultOfMethodCallIgnored
                    part.delete();
                }
                if (destination != null) {
                    //noinspection ResultOfMethodCallIgnored
                    destination.delete();
                }
                String code = "DOWNLOAD_FAILED";
                if (error instanceof SecurityException) {
                    code = "CHECKSUM_MISMATCH";
                } else if (cancelRequested) {
                    code = "CANCELLED";
                }
                call.reject("Update download failed: " + describe(error), code, error);
            } finally {
                if (connection != null) connection.disconnect();
                activeConnection = null;
                downloading.set(false);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        cancelRequested = true;
        HttpURLConnection connection = activeConnection;
        if (connection != null) {
            try {
                connection.disconnect();
            } catch (Exception ignored) {
                // best effort
            }
        }
        call.resolve();
    }

    private void emitProgress(long bytes, long total) {
        JSObject data = new JSObject();
        data.put("bytes", bytes);
        data.put("total", total > 0 ? total : 0);
        data.put("progress", total > 0 ? Math.min(100, Math.round(bytes * 100f / total)) : 0);
        notifyListeners("downloadProgress", data);
    }

    private File updatesDir() throws IOException {
        File dir = new File(getContext().getFilesDir(), UPDATES_DIR);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create the updates directory");
        }
        return dir;
    }

    private void deleteOldApks(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            String name = file.getName();
            if (name.endsWith(".apk") || name.endsWith(".apk.part")) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    // ── install ─────────────────────────────────────────────────────────────

    @PluginMethod
    public void install(PluginCall call) {
        String filePath = call.getString("path");
        if (filePath == null || filePath.trim().isEmpty()) {
            call.reject("path is required", "INVALID_PATH");
            return;
        }

        File apk;
        try {
            apk = validateUpdateFile(filePath.trim());
        } catch (Exception error) {
            call.reject("Refusing to install this file: " + describe(error), "INVALID_PATH", error);
            return;
        }

        // Fail before the system dialog: PackageInstaller would only say
        // "App not installed", leaving the user with no actionable next step.
        try {
            assertSameSigner(apk);
        } catch (SecurityException error) {
            call.reject(SIGNATURE_MISMATCH_MESSAGE, "SIGNATURE_MISMATCH");
            return;
        }

        if (!canInstallPackages()) {
            call.reject(
                    "Allow \"Install unknown apps\" for Grace Wood Industry to install updates.",
                    "INSTALL_PERMISSION_REQUIRED");
            return;
        }

        PluginCall previous = installCall;
        if (previous != null) {
            previous.reject("Superseded by a newer install request", "INSTALL_SUPERSEDED");
        }
        installCall = call;

        try {
            startInstallerSession(apk);
        } catch (Exception error) {
            installCall = null;
            call.reject("Could not start the system installer: " + describe(error), "INSTALL_FAILED", error);
        }
    }

    private File validateUpdateFile(String filePath) throws IOException {
        File dir = updatesDir();
        File apk = new File(filePath);
        String canonicalDir = dir.getCanonicalPath() + File.separator;
        String canonicalFile = apk.getCanonicalPath();
        if (!canonicalFile.startsWith(canonicalDir)) {
            throw new IOException("file is outside the updates directory");
        }
        if (!apk.getName().endsWith(".apk")) {
            throw new IOException("not an APK");
        }
        if (!apk.isFile() || apk.length() <= 0) {
            throw new IOException("file is missing or empty");
        }
        return apk;
    }

    /**
     * Compare the APK's signer with the installed app's certificate.
     *
     * Android requires both to match; a mismatch produces a generic
     * "App not installed" after the user has already confirmed the dialog.
     * Checking first turns that dead end into an actionable message. When the
     * certificates cannot be read, the system installer remains the judge.
     */
    @SuppressWarnings("deprecation")
    private void assertSameSigner(File apk) throws SecurityException {
        PackageManager manager = getContext().getPackageManager();
        String packageName = getContext().getPackageName();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        try {
            PackageInfo installed = manager.getPackageInfo(packageName, flags);
            PackageInfo archive = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (archive == null) {
                throw new SecurityException("The downloaded file is not a readable APK.");
            }

            List<byte[]> installedCerts = certificateBytes(installed, true);
            List<byte[]> updateCerts = certificateBytes(archive, false);
            // A signature scheme we cannot read (or an APK without one) is left
            // to PackageInstaller rather than blocked here.
            if (installedCerts.isEmpty() || updateCerts.isEmpty()) return;

            for (byte[] updateCert : updateCerts) {
                boolean known = false;
                for (byte[] installedCert : installedCerts) {
                    if (MessageDigest.isEqual(updateCert, installedCert)) {
                        known = true;
                        break;
                    }
                }
                if (!known) {
                    throw new SecurityException(SIGNATURE_MISMATCH_MESSAGE);
                }
            }
        } catch (PackageManager.NameNotFoundException error) {
            // The app is being replaced or removed right now; let the system
            // installer decide instead of guessing.
        }
    }

    private List<byte[]> certificateBytes(PackageInfo info, boolean includeHistory) {
        List<byte[]> result = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            SigningInfo signing = info.signingInfo;
            if (signing == null) return result;
            Signature[] signers = signing.hasMultipleSigners()
                    ? signing.getApkContentsSigners()
                    : includeHistory
                        ? signing.getSigningCertificateHistory()
                        : signing.getApkContentsSigners();
            if (signers != null) {
                for (Signature signer : signers) {
                    result.add(signer.toByteArray());
                }
            }
        } else if (info.signatures != null) {
            for (Signature signer : info.signatures) {
                result.add(signer.toByteArray());
            }
        }
        return result;
    }

    private void startInstallerSession(File apk) throws Exception {
        PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params =
                new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(getContext().getPackageName());

        int sessionId = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(sessionId);
        try {
            try (FileInputStream input = new FileInputStream(apk);
                 OutputStream output = session.openWrite("base.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
                session.fsync(output);
            }

            Intent resultIntent = new Intent(ACTION_INSTALL_RESULT)
                    .setPackage(getContext().getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // PackageInstaller fills in the confirmation Intent as an extra.
                flags |= PendingIntent.FLAG_MUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getBroadcast(
                    getContext(), sessionId, resultIntent, flags);
            session.commit(pendingIntent.getIntentSender());
        } finally {
            session.close();
        }
    }

    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
            } else {
                intent = new Intent(
                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getContext().getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open install settings", "SETTINGS_FAILED", error);
        }
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    private void requireAllowedScheme(URL url) throws IOException {
        String protocol = url.getProtocol();
        boolean isHttps = "https".equalsIgnoreCase(protocol);
        boolean isDebuggable =
                (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        boolean isDebugHttp = isDebuggable && "http".equalsIgnoreCase(protocol);
        if (!isHttps && !isDebugHttp) {
            throw new IOException("only https URLs are allowed");
        }
    }

    private String httpGet(URL url, int maxBytes) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
        connection.setReadTimeout(READ_TIMEOUT_MS);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("Accept", "application/json");
        connection.setRequestProperty("Cache-Control", "no-cache");
        try {
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("HTTP " + status);
            }
            try (InputStream input = new BufferedInputStream(connection.getInputStream())) {
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] buffer = new byte[8 * 1024];
                int total = 0;
                int read;
                while ((read = input.read(buffer)) != -1) {
                    total += read;
                    if (total > maxBytes) throw new IOException("response is too large");
                    output.write(buffer, 0, read);
                }
                return output.toString("UTF-8");
            }
        } finally {
            connection.disconnect();
        }
    }

    private String sanitizeFileName(String requested) {
        String name = requested == null ? "update.apk" : requested.trim();
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (name.isEmpty() || name.startsWith(".")) {
            name = "update" + name;
        }
        if (!name.endsWith(".apk")) {
            name = name + ".apk";
        }
        if (name.length() > 96) {
            name = name.substring(0, 92) + ".apk";
        }
        return name;
    }

    private String normalizeSha(String sha) {
        if (sha == null) return null;
        String normalized = sha.trim().toLowerCase();
        return normalized.matches("[a-f0-9]{64}") ? normalized : null;
    }

    private String toHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            builder.append(String.format("%02x", value & 0xff));
        }
        return builder.toString();
    }

    private String describe(Throwable error) {
        if (error == null) return "unknown error";
        String message = error.getMessage();
        return message == null || message.isEmpty() ? error.getClass().getSimpleName() : message;
    }
}
