/** Shared shapes for the release manifest served by GET /api/app/release. */

export interface WebReleaseInfo {
  version: string;
  buildId: string | null;
  builtAt: string | null;
}

export interface AndroidReleaseInfo {
  versionCode: number;
  versionName: string;
  /** Absolute URL to the APK (normalised from the server's relative path). */
  url: string;
  /** Lowercase hex SHA-256 of the APK — verified before it is installed. */
  sha256: string;
  /** APK size in bytes (used for progress and sanity checks). */
  size: number;
  notes: string | null;
  mandatory: boolean;
  /** Installed builds below this versionCode must update. */
  minSupportedVersionCode: number | null;
  /**
   * When true, the APK may be downloaded in the background over a cellular
   * connection. Defaults to false: mobile data is only spent on an explicit
   * tap. Set per release by the publisher.
   */
  autoDownloadOnCellular: boolean;
  publishedAt: string | null;
}

export interface ReleaseManifest {
  schema: number;
  web: WebReleaseInfo;
  android: AndroidReleaseInfo | null;
}
