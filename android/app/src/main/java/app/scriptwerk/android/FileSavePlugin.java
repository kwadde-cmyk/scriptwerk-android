package app.scriptwerk.android;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Saves a file through the Storage Access Framework picker (Downloads, SD card, USB OTG).
 * ACTION_CREATE_DOCUMENT needs no runtime storage permission on minSdk 24 through targetSdk 36.
 */
@CapacitorPlugin(name = "FileSave")
public class FileSavePlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }

    @PluginMethod
    public void saveFile(PluginCall call) {
        String filename = call.getString("filename");
        if (filename == null || filename.trim().isEmpty()) {
            call.reject("filename required");
            return;
        }
        String dataBase64 = call.getString("dataBase64");
        if (dataBase64 == null) {
            call.reject("dataBase64 required");
            return;
        }
        String mimeType = call.getString("mimeType");
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = inferMimeType(filename);
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, sanitizeFilename(filename));
        startActivityForResult(call, intent, "saveFileResult");
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null
            || result.getResultCode() != Activity.RESULT_OK
            || result.getData() == null
            || result.getData().getData() == null) {
            call.resolve(cancelled());
            return;
        }
        final Uri uri = result.getData().getData();
        final String dataBase64 = call.getString("dataBase64");
        io.execute(() -> {
            try {
                byte[] bytes = Base64.decode(dataBase64 == null ? "" : dataBase64, Base64.DEFAULT);
                OutputStream out = getContext().getContentResolver().openOutputStream(uri);
                if (out == null) throw new IllegalStateException("openOutputStream failed");
                try {
                    out.write(bytes);
                    out.flush();
                } finally {
                    try {
                        out.close();
                    } catch (Exception ignored) {
                    }
                }
                JSObject ret = new JSObject();
                ret.put("saved", true);
                call.resolve(ret);
            } catch (Exception e) {
                String msg = e.getMessage();
                call.reject(msg == null || msg.isEmpty() ? "save failed" : msg);
            }
        });
    }

    static String inferMimeType(String filename) {
        String lower = filename == null ? "" : filename.toLowerCase(Locale.US);
        if (lower.endsWith(".zip")) return "application/zip";
        if (lower.endsWith(".psbt") || lower.endsWith(".txn")) return "application/octet-stream";
        if (lower.endsWith(".jsonl")) return "application/jsonl";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".bsms")) return "text/plain";
        if (lower.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    static String sanitizeFilename(String filename) {
        String name = filename.trim().replace('\\', '/');
        int slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.substring(slash + 1);
        return name.isEmpty() ? "download" : name;
    }

    private static JSObject cancelled() {
        JSObject ret = new JSObject();
        ret.put("saved", false);
        ret.put("cancelled", true);
        return ret;
    }
}
