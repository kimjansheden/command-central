package app.commandcentral.mobile;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.Set;

/**
 * The request contract shared with the server's `src/requestSignature.ts`,
 * kept free of Android types so it can be unit tested.
 *
 * <p>Only the exact (method, path) pairs below are ever sent or signed. A path
 * is relative to the public URL, has no query, and contains only lower-case
 * letters, digits, '-' and single '/' separators.
 */
final class SignedRequest {
  private SignedRequest() {}

  private static final Set<String> ROUTES =
      Set.of(
          "GET api/health",
          "GET api/session",
          "GET api/snapshot",
          "POST api/pair",
          "POST api/titan/register/options",
          "POST api/titan/register",
          "POST api/titan/login/options",
          "POST api/titan/login",
          "POST api/lock",
          "POST api/action",
          "POST api/attachments",
          "GET api/app/update",
          "GET api/app/package");

  /** The longest wait for an answer: starting a chat or archiving many can take ten minutes. */
  static final int MAX_READ_TIMEOUT_MS = 660_000;

  /** The page's time limit for one call; without a usable one the longest applies. */
  static int readTimeoutMs(Integer requested) {
    // Java reads a zero as no limit at all.
    if (requested == null || requested <= 0) return MAX_READ_TIMEOUT_MS;
    return Math.min(requested, MAX_READ_TIMEOUT_MS);
  }

  /** True only for an allowed route, exactly as written above. */
  static boolean allowed(String method, String path) {
    return path != null
        && path.matches("^api(/[a-z0-9-]+)+$")
        && ROUTES.contains(method + " " + path);
  }

  /** The text the phone signs: CC1, method, path, time, nonce, body SHA-256 in hex. */
  static String signedText(String method, String path, long timeMs, String nonce, byte[] body) {
    return String.join(
        "\n", "CC1", method, path, Long.toString(timeMs), nonce, hex(sha256(body)));
  }

  /** The device id: base64url SHA-256 of the public key (SPKI DER), without padding. */
  static String deviceId(byte[] spki) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(sha256(spki));
  }

  /** A text body as the bytes that are both sent and hashed. */
  static byte[] bodyBytes(String body) {
    return body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
  }

  static byte[] sha256(byte[] value) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(value);
    } catch (NoSuchAlgorithmException error) {
      throw new IllegalStateException(error);
    }
  }

  private static String hex(byte[] value) {
    StringBuilder out = new StringBuilder(value.length * 2);
    for (byte item : value) out.append(String.format("%02x", item));
    return out.toString();
  }
}
