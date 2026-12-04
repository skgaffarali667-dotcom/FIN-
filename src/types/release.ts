export interface AppRelease {
  id: string;
  version_name: string;        // e.g. "1.0.5"
  version_code: number;        // integer, e.g. 105 (must be > previous)
  release_title?: string;      // e.g. "FINVOYAGE v1.0.5 – Instant Draw & UPI Update"
  release_notes: string;       // What's new bullet points
  apk_file_name: string;       // e.g. "finvoyage-v1.0.5-105.apk"
  apk_file_path: string;       // path in Supabase storage bucket
  apk_download_url: string;    // direct public download URL
  file_size_bytes: number;     // exact size in bytes
  sha256_checksum: string;     // SHA-256 hex string
  min_android_version: string; // e.g. "Android 8.0 (API 26)"
  architecture: string;        // e.g. "Universal (arm64-v8a, armeabi-v7a)"
  package_name: string;        // "com.aistudio.finvoyage.bktix"
  is_published: boolean;       // public users only see active/published releases
  is_latest: boolean;          // marquee release
  is_mandatory: boolean;       // force update flag (Yes/No)
  download_count: number;      // total downloads recorded
  created_at: string;
  updated_at: string;
  created_by?: string;
}

export interface AndroidLatestReleasePayload {
  id?: string;
  version_name: string;
  version_code: number;
  release_title: string;
  release_notes: string;
  apk_download_url: string;
  file_size_bytes: number;
  min_android_version?: string;
  force_update: boolean;
  release_date: string;
  sha256_checksum: string;
  package_name: string;
}

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  isConfigured: boolean;
}
