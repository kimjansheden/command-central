package app.commandcentral.mobile;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Base64;
import org.junit.Test;

/**
 * The phone's half of the request contract. The expected values were produced
 * by the server's `src/requestSignature.ts` for the same synthetic inputs, so
 * these tests fail if the two halves drift apart.
 */
public class SignedRequestTest {
  // A synthetic public key generated for this test only.
  private static final String SPKI =
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEOW5Td6dsvCGcTRehWDolFsNRo/nwpAG+gX/9U8LloyNuItYVcMvaGfuDJNkTbODo7f9JL4o02kMOw/QcExM+dw==";

  @Test
  public void signedTextMatchesTheServer() {
    assertEquals(
        "CC1\nPOST\napi/action\n1800000000000\n00000000000000000000000000000000\n"
            + "975d604e4d09afb89817dd0e10fbce3f92c639d3efcb967e79a925c42cfabc0e",
        SignedRequest.signedText(
            "POST",
            "api/action",
            1_800_000_000_000L,
            "00000000000000000000000000000000",
            SignedRequest.bodyBytes("{\"action\":\"snapshot\"}")));
  }

  @Test
  public void deviceIdMatchesTheServer() {
    assertEquals(
        "0Dg8M9wqJDvqi6MOFxRpDWtIf1KPklCoab5wIFMW7P8",
        SignedRequest.deviceId(Base64.getDecoder().decode(SPKI)));
  }

  @Test
  public void waitsAsLongAsThePageAsksButNeverWithoutALimit() {
    assertEquals(30_000, SignedRequest.readTimeoutMs(30_000));
    for (Integer unusable : new Integer[] {null, 0, -1, 660_001})
      assertEquals(660_000, SignedRequest.readTimeoutMs(unusable));
  }

  @Test
  public void allowsOnlyTheListedRoutes() {
    assertTrue(SignedRequest.allowed("GET", "api/snapshot"));
    assertTrue(SignedRequest.allowed("POST", "api/action"));
    assertTrue(SignedRequest.allowed("POST", "api/titan/login"));
    assertFalse(SignedRequest.allowed("GET", "api/action"));
    assertFalse(SignedRequest.allowed("POST", "api/remote/pairing"));
    for (String path :
        new String[] {
          "../command-central/api/action",
          "api/../api/action",
          "api//action",
          "api/action?x=1",
          "api/%61ction",
          "API/action",
          "https://elsewhere/api/action",
          "api\\action",
          "/api/action",
          ""
        }) assertFalse(path, SignedRequest.allowed("POST", path));
    assertFalse(SignedRequest.allowed("POST", null));
  }
}
