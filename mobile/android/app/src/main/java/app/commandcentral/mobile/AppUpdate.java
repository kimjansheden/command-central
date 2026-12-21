package app.commandcentral.mobile;

import java.security.MessageDigest;

/**
 * An app release offered by Command Central, kept free of Android types so it
 * can be unit tested. Only a well-formed offer of a higher version is taken,
 * and a download counts only with exactly the offered size and SHA-256. The
 * system installer then accepts it only when it is signed with this app's
 * certificate.
 */
final class AppUpdate {
  /** A larger package is refused, as on the server. */
  static final long MAX_BYTES = 200L * 1024 * 1024;

  final long versionCode;
  final String versionName;
  final String sha256;
  final long sizeBytes;

  private AppUpdate(long versionCode, String versionName, String sha256, long sizeBytes) {
    this.versionCode = versionCode;
    this.versionName = versionName;
    this.sha256 = sha256;
    this.sizeBytes = sizeBytes;
  }

  /** The offer when it is well formed and newer than `installedVersionCode`, else null. */
  static AppUpdate offered(
      long versionCode,
      String versionName,
      String sha256,
      long sizeBytes,
      long installedVersionCode) {
    if (versionCode <= installedVersionCode
        || versionName == null
        || !versionName.matches("^\\d+\\.\\d+\\.\\d+$")
        || sha256 == null
        || !sha256.matches("^[0-9a-f]{64}$")
        || sizeBytes <= 0
        || sizeBytes > MAX_BYTES) return null;
    return new AppUpdate(versionCode, versionName, sha256, sizeBytes);
  }

  /** True when the downloaded bytes are exactly the offered package. */
  boolean matches(long size, byte[] digest) {
    return size == sizeBytes && MessageDigest.isEqual(hex(digest).getBytes(), sha256.getBytes());
  }

  static String hex(byte[] value) {
    StringBuilder out = new StringBuilder(value.length * 2);
    for (byte item : value) out.append(String.format("%02x", item));
    return out.toString();
  }
}
