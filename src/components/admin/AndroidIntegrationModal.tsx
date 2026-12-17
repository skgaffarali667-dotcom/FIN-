import React, { useState } from 'react';
import {
  Smartphone,
  Copy,
  Check,
  X,
  FileCode,
  ShieldCheck,
  Download,
  Code,
} from 'lucide-react';
import { getSupabaseConfig } from '../../lib/supabase';

interface AndroidIntegrationModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const AndroidIntegrationModal: React.FC<AndroidIntegrationModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [activeCodeTab, setActiveCodeTab] = useState<'checker' | 'installer' | 'manifest' | 'usage'>('checker');
  const [copiedTab, setCopiedTab] = useState<string | null>(null);

  const config = getSupabaseConfig();
  const supabaseUrl = config.url || 'https://YOUR_SUPABASE_PROJECT.supabase.co';
  const anonKey = config.anonKey || 'YOUR_SUPABASE_ANON_KEY';

  if (!isOpen) return null;

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(textarea);
      }
    }
    setCopiedTab(key);
    setTimeout(() => setCopiedTab(null), 2000);
  };

  const CHECKER_CODE = `package com.aistudio.finvoyage.bktix.updater

import android.content.Context
import android.os.Build
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class AppUpdateInfo(
    val id: String,
    val versionName: String,
    val versionCode: Int,
    val releaseTitle: String,
    val releaseNotes: String,
    val apkDownloadUrl: String,
    val fileSizeBytes: Long,
    val minAndroidVersion: String,
    val sha256Checksum: String,
    val forceUpdate: Boolean,
    val releaseDate: String,
    val packageName: String
)

object FinvoyageUpdateChecker {
    private const val TAG = "FinvoyageUpdater"

    // Connected to the SAME Supabase project as fin-two-lac.vercel.app
    private const val SUPABASE_URL = "${supabaseUrl}"
    private const val SUPABASE_ANON_KEY = "${anonKey}"

    /**
     * Checks Supabase Android Update API (RPC -> View/Table fallback)
     * for the latest active published release.
     */
    suspend fun checkForUpdate(context: Context): AppUpdateInfo? = withContext(Dispatchers.IO) {
        try {
            val currentVersionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode.toInt()
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0).versionCode
            }

            // 1. Primary Hardened RPC Endpoint
            val jsonObj = fetchLatestJsonObject("$SUPABASE_URL/rest/v1/rpc/get_latest_apk_release")
                ?: fetchLatestFromTable("$SUPABASE_URL/rest/v1/app_releases?package_name=eq.com.aistudio.finvoyage.bktix&is_published=eq.true&order=is_latest.desc,version_code.desc&limit=1")
                ?: return@withContext null

            val remoteVersionCode = jsonObj.optInt("version_code", 0)
            if (remoteVersionCode <= currentVersionCode) {
                return@withContext null
            }

            val versionName = jsonObj.optString("version_name", "")
            val downloadUrl = jsonObj.optString("apk_download_url", "")
            if (versionName.isBlank() || downloadUrl.isBlank()) {
                return@withContext null
            }

            return@withContext AppUpdateInfo(
                id = jsonObj.optString("id", ""),
                versionName = versionName,
                versionCode = remoteVersionCode,
                releaseTitle = jsonObj.optString("release_title", "FINVOYAGE v$versionName"),
                releaseNotes = jsonObj.optString("release_notes", ""),
                apkDownloadUrl = downloadUrl,
                fileSizeBytes = jsonObj.optLong("file_size_bytes", 0L),
                minAndroidVersion = jsonObj.optString("min_android_version", "Android 8.0 (API 26)"),
                sha256Checksum = jsonObj.optString("sha256_checksum", ""),
                forceUpdate = jsonObj.optBoolean("force_update", jsonObj.optBoolean("is_mandatory", false)),
                releaseDate = jsonObj.optString("release_date", jsonObj.optString("created_at", "")),
                packageName = jsonObj.optString("package_name", "com.aistudio.finvoyage.bktix")
            )
        } catch (e: Exception) {
            Log.e(TAG, "Failed to check for updates: \${e.message}", e)
        }
        return@withContext null
    }

    private fun fetchLatestJsonObject(endpoint: String): JSONObject? {
        return try {
            val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                doOutput = true
                connectTimeout = 8000
                readTimeout = 8000
            }
            connection.outputStream.use { it.write("{}".toByteArray()) }
            if (connection.responseCode in 200..299) {
                val body = connection.inputStream.bufferedReader().use { it.readText() }
                val obj = JSONObject(body)
                if (obj.has("version_code")) obj else null
            } else null
        } catch (_: Exception) {
            null
        }
    }

    private fun fetchLatestFromTable(endpoint: String): JSONObject? {
        return try {
            val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                setRequestProperty("Accept", "application/json")
                connectTimeout = 8000
                readTimeout = 8000
            }
            if (connection.responseCode == 200) {
                val array = JSONArray(connection.inputStream.bufferedReader().use { it.readText() })
                if (array.length() > 0) array.getJSONObject(0) else null
            } else null
        } catch (_: Exception) {
            null
        }
    }
}`;

  const INSTALLER_CODE = `package com.aistudio.finvoyage.bktix.updater

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

object ApkInstallManager {
    private const val SUPABASE_URL = "${supabaseUrl}"
    private const val SUPABASE_ANON_KEY = "${anonKey}"
    const val OFFICIAL_DOWNLOAD_PAGE_URL = "https://fin-two-lac.vercel.app/"

    fun openOfficialUpdatePage(activity: Activity) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(OFFICIAL_DOWNLOAD_PAGE_URL))
        activity.startActivity(intent)
    }

    fun showUpdateDialog(activity: Activity, updateInfo: AppUpdateInfo) {
        val sizeMb = String.format("%.1f MB", updateInfo.fileSizeBytes / (1024.0 * 1024.0))
        val builder = AlertDialog.Builder(activity)
            .setTitle("\${updateInfo.releaseTitle} (v\${updateInfo.versionName})")
            .setMessage("Size: $sizeMb\\n\\nWhat's New:\\n\${updateInfo.releaseNotes}")
            .setPositiveButton("Download & Update") { _, _ ->
                downloadAndInstall(activity, updateInfo)
            }
            .setNeutralButton("Open Update Page") { _, _ ->
                openOfficialUpdatePage(activity)
            }

        if (updateInfo.forceUpdate) {
            builder.setCancelable(false) // Mandatory update: user cannot dismiss
        } else {
            builder.setNegativeButton("Later", null)
            builder.setCancelable(true)
        }

        builder.show()
    }

    private fun downloadAndInstall(activity: Activity, updateInfo: AppUpdateInfo) {
        val progressDialog = AlertDialog.Builder(activity)
            .setTitle("Downloading FINVOYAGE v\${updateInfo.versionName}...")
            .setMessage("Downloading and verifying official SHA-256 package integrity.")
            .setCancelable(false)
            .create()
        progressDialog.show()

        CoroutineScope(Dispatchers.IO).launch {
            try {
                val cacheDir = File(activity.getExternalFilesDir(null), "updates")
                if (!cacheDir.exists()) cacheDir.mkdirs()

                val apkFile = File(cacheDir, "finvoyage-v\${updateInfo.versionName}-\${updateInfo.versionCode}.apk")

                // 1. Download APK binary reliably following HTTP redirects
                val conn = (URL(updateInfo.apkDownloadUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 15000
                    readTimeout = 60000
                }
                if (conn.responseCode !in 200..299) {
                    throw IllegalStateException("Server returned HTTP \${conn.responseCode}")
                }
                conn.inputStream.use { input ->
                    FileOutputStream(apkFile).use { output ->
                        input.copyTo(output, bufferSize = 16384)
                    }
                }

                // 2. Cryptographic SHA-256 verification
                if (updateInfo.sha256Checksum.isNotBlank()) {
                    val digest = MessageDigest.getInstance("SHA-256")
                    apkFile.inputStream().use { stream ->
                        val buffer = ByteArray(16384)
                        var read = stream.read(buffer)
                        while (read > 0) {
                            digest.update(buffer, 0, read)
                            read = stream.read(buffer)
                        }
                    }
                    val hash = digest.digest().joinToString("") { "%02x".format(it) }
                    if (!hash.equals(updateInfo.sha256Checksum, ignoreCase = true)) {
                        apkFile.delete()
                        throw IllegalStateException("Downloaded APK SHA-256 verification failed!")
                    }
                }

                // 3. Signing certificate verification against currently installed package
                if (!verifyApkSigningCertificate(activity, apkFile)) {
                    apkFile.delete()
                    throw SecurityException("APK signing certificate mismatch! Installation aborted.")
                }

                // 4. Record verified download counter in Supabase
                if (updateInfo.id.isNotBlank()) {
                    recordDownloadCount(updateInfo.id)
                }

                withContext(Dispatchers.Main) {
                    progressDialog.dismiss()
                    promptInstall(activity, apkFile)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    progressDialog.dismiss()
                    AlertDialog.Builder(activity)
                        .setTitle("Update Download Failed")
                        .setMessage(e.localizedMessage ?: "Network error downloading update.")
                        .setPositiveButton("Retry") { _, _ -> downloadAndInstall(activity, updateInfo) }
                        .setNegativeButton(if (updateInfo.forceUpdate) "Exit" else "Cancel") { _, _ ->
                            if (updateInfo.forceUpdate) activity.finish()
                        }
                        .show()
                }
            }
        }
    }

    private fun promptInstall(activity: Activity, apkFile: File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!activity.packageManager.canRequestPackageInstalls()) {
                val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).apply {
                    data = Uri.parse("package:\${activity.packageName}")
                }
                activity.startActivity(intent)
                return
            }
        }

        val apkUri: Uri = FileProvider.getUriForFile(
            activity,
            "\${activity.packageName}.fileprovider",
            apkFile
        )

        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(apkUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        activity.startActivity(installIntent)
    }

    @Suppress("DEPRECATION")
    private fun verifyApkSigningCertificate(context: Context, apkFile: File): Boolean {
        val pm = context.packageManager
        val installedSigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                .signingInfo?.apkContentsSigners
        } else {
            pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES).signatures
        } ?: return false

        val archiveFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val archiveInfo = pm.getPackageArchiveInfo(apkFile.absolutePath, archiveFlags) ?: return false
        if (archiveInfo.packageName != context.packageName) return false

        val archiveSigs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            archiveInfo.signingInfo?.apkContentsSigners
        } else {
            archiveInfo.signatures
        } ?: return false

        val installedHashes = installedSigs.map { sha256Cert(it.toByteArray()) }.toSet()
        return archiveSigs.any { sha256Cert(it.toByteArray()) in installedHashes }
    }

    private fun sha256Cert(bytes: ByteArray): String {
        return MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    }

    private fun recordDownloadCount(releaseId: String) {
        try {
            val conn = (URL("$SUPABASE_URL/rest/v1/rpc/increment_release_downloads").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                setRequestProperty("apikey", SUPABASE_ANON_KEY)
                setRequestProperty("Authorization", "Bearer $SUPABASE_ANON_KEY")
                setRequestProperty("Content-Type", "application/json")
                doOutput = true
                connectTimeout = 5000
                readTimeout = 5000
            }
            conn.outputStream.use { it.write("""{"release_id":"$releaseId"}""".toByteArray()) }
            conn.responseCode
        } catch (_: Exception) {
            // non-fatal telemetry
        }
    }
}`;

  const MANIFEST_CODE = `<!-- 1. Add permissions in your AndroidManifest.xml -->
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />

<!-- 2. Inside <application> tag, configure FileProvider -->
<provider
    android:name="androidx.core.content.FileProvider"
    android:authorities="\${applicationId}.fileprovider"
    android:exported="false"
    android:grantUriPermissions="true">
    <meta-data
        android:name="android.support.FILE_PROVIDER_PATHS"
        android:resource="@xml/file_paths" />
</provider>

<!-- 3. Create res/xml/file_paths.xml with content: -->
<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <external-files-path name="update_apks" path="updates" />
</paths>`;

  const USAGE_CODE = `// In your MainActivity.kt onCreate() method:
import com.aistudio.finvoyage.bktix.updater.FinvoyageUpdateChecker
import com.aistudio.finvoyage.bktix.updater.ApkInstallManager
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        // Check Supabase for the latest active APK release on launch
        lifecycleScope.launch {
            val update = FinvoyageUpdateChecker.checkForUpdate(this@MainActivity)
            if (update != null) {
                ApkInstallManager.showUpdateDialog(this@MainActivity, update)
            }
        }
    }
}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col border border-slate-200 shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="p-6 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-slate-900">
                Android APK Update Integration Guide
              </h3>
              <p className="text-xs text-slate-500">
                Kotlin integration snippet for your separate <code className="font-mono">com.aistudio.finvoyage.bktix</code> Android project.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Code Tabs */}
        <div className="flex border-b border-slate-200 bg-white px-6 pt-3 gap-2 overflow-x-auto text-xs font-bold">
          <button
            onClick={() => setActiveCodeTab('checker')}
            className={`pb-3 px-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              activeCodeTab === 'checker'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <FileCode className="w-3.5 h-3.5" />
            <span>1. FinvoyageUpdateChecker.kt</span>
          </button>

          <button
            onClick={() => setActiveCodeTab('installer')}
            className={`pb-3 px-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              activeCodeTab === 'installer'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>2. ApkInstallManager.kt</span>
          </button>

          <button
            onClick={() => setActiveCodeTab('manifest')}
            className={`pb-3 px-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              activeCodeTab === 'manifest'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>3. AndroidManifest.xml &amp; FileProvider</span>
          </button>

          <button
            onClick={() => setActiveCodeTab('usage')}
            className={`pb-3 px-3 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
              activeCodeTab === 'usage'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Code className="w-3.5 h-3.5" />
            <span>4. MainActivity Usage</span>
          </button>
        </div>

        {/* Code Body */}
        <div className="flex-1 p-6 overflow-y-auto bg-slate-900 text-slate-100 font-mono text-xs leading-relaxed relative">
          <div className="absolute top-4 right-4 z-10">
            <button
              onClick={() => {
                const code =
                  activeCodeTab === 'checker'
                    ? CHECKER_CODE
                    : activeCodeTab === 'installer'
                    ? INSTALLER_CODE
                    : activeCodeTab === 'manifest'
                    ? MANIFEST_CODE
                    : USAGE_CODE;
                handleCopy(activeCodeTab, code);
              }}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-sans font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow"
            >
              {copiedTab === activeCodeTab ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-300" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Code</span>
                </>
              )}
            </button>
          </div>

          <pre className="overflow-x-auto pr-24">
            {activeCodeTab === 'checker' && CHECKER_CODE}
            {activeCodeTab === 'installer' && INSTALLER_CODE}
            {activeCodeTab === 'manifest' && MANIFEST_CODE}
            {activeCodeTab === 'usage' && USAGE_CODE}
          </pre>
        </div>

        {/* Modal Footer Notes */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              <strong>Same Keystore &amp; Package Name:</strong> Existing Android user sessions and app data stay preserved across updates.
            </span>
          </div>

          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg font-bold transition-colors cursor-pointer"
          >
            Close Guide
          </button>
        </div>
      </div>
    </div>
  );
};
