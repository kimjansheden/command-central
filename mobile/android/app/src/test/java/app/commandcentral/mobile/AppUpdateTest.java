package app.commandcentral.mobile;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.Test;

/** Synthetic offers; only their shape and the digest of synthetic bytes matter. */
public class AppUpdateTest {
  private static final byte[] BYTES = "synthetic-apk-bytes".getBytes(StandardCharsets.UTF_8);
  private static final String DIGEST = AppUpdate.hex(SignedRequest.sha256(BYTES));

  @Test
  public void takesOnlyAWellFormedNewerOffer() {
    assertNotNull(AppUpdate.offered(2000, "0.2.0", DIGEST, BYTES.length, 1000));
    assertNull(AppUpdate.offered(1000, "0.1.0", DIGEST, BYTES.length, 1000));
    assertNull(AppUpdate.offered(999, "0.0.999", DIGEST, BYTES.length, 1000));
    assertNull(AppUpdate.offered(2000, "0.2", DIGEST, BYTES.length, 1000));
    assertNull(AppUpdate.offered(2000, "0.2.0", DIGEST.toUpperCase(), BYTES.length, 1000));
    assertNull(AppUpdate.offered(2000, "0.2.0", DIGEST, 0, 1000));
    assertNull(AppUpdate.offered(2000, "0.2.0", DIGEST, AppUpdate.MAX_BYTES + 1, 1000));
  }

  @Test
  public void acceptsOnlyTheExactOfferedBytes() {
    AppUpdate update = AppUpdate.offered(2000, "0.2.0", DIGEST, BYTES.length, 1000);
    assertTrue(update.matches(BYTES.length, SignedRequest.sha256(BYTES)));
    assertFalse(update.matches(BYTES.length - 1, SignedRequest.sha256(BYTES)));
    assertFalse(update.matches(BYTES.length, SignedRequest.sha256(new byte[] {1})));
  }
}
