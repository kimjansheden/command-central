package app.commandcentral.mobile;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.CancellationSignal;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.security.keystore.StrongBoxUnavailableException;
import androidx.annotation.NonNull;
import androidx.core.content.FileProvider;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * The only way the bundled dashboard reaches Command Central. It owns the
 * phone's signing key (P-256 in the Android keystore, never exportable), signs
 * only allow-listed routes against the public URL fixed at build time, scans
 * pairing QR codes in the app, performs Titan logins through Credential
 * Manager, so WebAuthn reports this app's signing key as its origin, and
 * installs newer versions of this app that Command Central offers.
 */
@CapacitorPlugin(name = "CommandCentral")
public class CommandCentralPlugin extends Plugin {
  private static final String KEY_ALIAS = "command-central-device";
  /** Room for the largest picture the server sends: 10 MiB, which is 13.4 MiB as base64. */
  private static final int MAX_RESPONSE_BYTES = 14 * 1024 * 1024;
  /** An update, or its offer, of which nothing has arrived for this long is given up. */
  private static final int UPDATE_TIMEOUT_MS = 30_000;
  private static final String CANCELLED = "CANCELLED";
  private static final String INSTALL_PERMISSION = "INSTALL_PERMISSION";
  private static final String NO_UPDATE = "NO_UPDATE";
  private final ExecutorService network = Executors.newFixedThreadPool(4);
  private final SecureRandom random = new SecureRandom();

  @PluginMethod
  public void request(PluginCall call) {
    String method = call.getString("method", "GET");
    String path = call.getString("path", "");
    String body = call.getString("body", "");
    int timeoutMs = SignedRequest.readTimeoutMs(call.getInt("timeoutMs"));
    if (!SignedRequest.allowed(method, path)) {
      call.reject("Route not allowed");
      return;
    }
    network.execute(
        () -> {
          try {
            call.resolve(send(method, path, SignedRequest.bodyBytes(body), timeoutMs));
          } catch (Exception error) {
            call.reject("Request failed");
          }
        });
  }

  @PluginMethod
  public void publicKey(PluginCall call) {
    try {
      JSObject result = new JSObject();
      result.put("publicKey", Base64.getEncoder().encodeToString(spki()));
      call.resolve(result);
    } catch (Exception error) {
      call.reject("Key unavailable");
    }
  }

  @PluginMethod
  public void scanCode(PluginCall call) {
    GmsBarcodeScannerOptions options =
        new GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build();
    GmsBarcodeScanning.getClient(getActivity(), options)
        .startScan()
        .addOnSuccessListener(
            barcode -> {
              JSObject result = new JSObject();
              result.put("text", barcode.getRawValue() == null ? "" : barcode.getRawValue());
              call.resolve(result);
            })
        .addOnCanceledListener(() -> call.reject("Scan cancelled", CANCELLED))
        .addOnFailureListener(error -> call.reject("Scan failed"));
  }

  @PluginMethod
  public void createCredential(PluginCall call) {
    String requestJson = call.getString("requestJson", "");
    CredentialManager.create(getContext())
        .createCredentialAsync(
            getActivity(),
            new CreatePublicKeyCredentialRequest(requestJson),
            new CancellationSignal(),
            network,
            new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
              @Override
              public void onResult(CreateCredentialResponse response) {
                if (!(response instanceof CreatePublicKeyCredentialResponse)) {
                  call.reject("Unexpected credential");
                  return;
                }
                JSObject result = new JSObject();
                result.put(
                    "responseJson",
                    ((CreatePublicKeyCredentialResponse) response).getRegistrationResponseJson());
                call.resolve(result);
              }

              @Override
              public void onError(@NonNull CreateCredentialException error) {
                if (error instanceof CreateCredentialCancellationException)
                  call.reject("Cancelled", CANCELLED);
                else call.reject("Registration failed");
              }
            });
  }

  @PluginMethod
  public void getCredential(PluginCall call) {
    String requestJson = call.getString("requestJson", "");
    GetCredentialRequest request =
        new GetCredentialRequest.Builder()
            .addCredentialOption(new GetPublicKeyCredentialOption(requestJson))
            .build();
    CredentialManager.create(getContext())
        .getCredentialAsync(
            getActivity(),
            request,
            new CancellationSignal(),
            network,
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
              @Override
              public void onResult(GetCredentialResponse response) {
                if (!(response.getCredential() instanceof PublicKeyCredential)) {
                  call.reject("Unexpected credential");
                  return;
                }
                JSObject result = new JSObject();
                result.put(
                    "responseJson",
                    ((PublicKeyCredential) response.getCredential())
                        .getAuthenticationResponseJson());
                call.resolve(result);
              }

              @Override
              public void onError(@NonNull GetCredentialException error) {
                if (error instanceof GetCredentialCancellationException)
                  call.reject("Cancelled", CANCELLED);
                else call.reject("Login failed");
              }
            });
  }

  /** Says whether Command Central offers a newer version of this app. */
  @PluginMethod
  public void checkUpdate(PluginCall call) {
    network.execute(
        () -> {
          try {
            AppUpdate update = offeredUpdate();
            JSObject result = new JSObject();
            result.put("available", update != null);
            result.put("installed", BuildConfig.VERSION_NAME);
            if (update != null) result.put("versionName", update.versionName);
            call.resolve(result);
          } catch (Exception error) {
            call.reject("Update check failed");
          }
        });
  }

  /**
   * Downloads the offered version, checks its size, SHA-256, package, version
   * and signing certificate, and hands it to the system installer, which asks
   * the user. Without the install permission it opens that setting instead.
   */
  @PluginMethod
  public void installUpdate(PluginCall call) {
    if (!getContext().getPackageManager().canRequestPackageInstalls()) {
      Intent settings =
          new Intent(
              Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
              Uri.parse("package:" + getContext().getPackageName()));
      getActivity().runOnUiThread(() -> getActivity().startActivity(settings));
      call.reject("Install permission needed", INSTALL_PERMISSION);
      return;
    }
    network.execute(
        () -> {
          try {
            AppUpdate update = offeredUpdate();
            if (update == null) {
              call.reject("No update", NO_UPDATE);
              return;
            }
            File apk = download(update);
            Intent install =
                new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(
                        FileProvider.getUriForFile(
                            getContext(), getContext().getPackageName() + ".fileprovider", apk),
                        "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> getActivity().startActivity(install));
            JSObject result = new JSObject();
            result.put("versionName", update.versionName);
            call.resolve(result);
          } catch (Exception error) {
            call.reject("Update failed");
          }
        });
  }

  /** The newer version Command Central offers, or null. */
  private AppUpdate offeredUpdate() throws Exception {
    JSObject reply = send("GET", "api/app/update", new byte[0], UPDATE_TIMEOUT_MS);
    if (reply.getInteger("status", 0) != 200) throw new IllegalStateException("Unavailable");
    JSONObject offer = new JSONObject(reply.getString("body", "{}"));
    if (offer.isNull("versionCode")) return null;
    return AppUpdate.offered(
        offer.getLong("versionCode"),
        offer.getString("versionName"),
        offer.getString("sha256"),
        offer.getLong("sizeBytes"),
        installedPackage().getLongVersionCode());
  }

  /** Streams the offered package to the cache and keeps it only if it is exactly that release of this app. */
  private File download(AppUpdate update) throws Exception {
    File directory = new File(getContext().getCacheDir(), "updates");
    if (!directory.isDirectory() && !directory.mkdirs())
      throw new IllegalStateException("No cache");
    File apk = new File(directory, "CommandCentral.apk");
    HttpURLConnection connection =
        connect("GET", "api/app/package", new byte[0], UPDATE_TIMEOUT_MS);
    try {
      if (connection.getResponseCode() != 200) throw new IllegalStateException("Unavailable");
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      long size = 0;
      try (InputStream in = connection.getInputStream();
          OutputStream out = new FileOutputStream(apk)) {
        byte[] buffer = new byte[65536];
        int count;
        while ((count = in.read(buffer)) != -1) {
          size += count;
          if (size > update.sizeBytes) throw new IllegalStateException("Too large");
          digest.update(buffer, 0, count);
          out.write(buffer, 0, count);
        }
      }
      PackageManager packages = getContext().getPackageManager();
      PackageInfo archive =
          packages.getPackageArchiveInfo(
              apk.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
      if (!update.matches(size, digest.digest())
          || archive == null
          || !getContext().getPackageName().equals(archive.packageName)
          || archive.getLongVersionCode() != update.versionCode
          || !sameSigner(archive, installedPackage())) {
        apk.delete();
        throw new IllegalStateException("Not this release");
      }
      return apk;
    } finally {
      connection.disconnect();
    }
  }

  private PackageInfo installedPackage() throws Exception {
    return getContext()
        .getPackageManager()
        .getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
  }

  /** True when the archive is signed by this app's certificate; an unreadable archive signer is left to the installer's own check. */
  private static boolean sameSigner(PackageInfo archive, PackageInfo installed) {
    if (archive.signingInfo == null) return true;
    if (installed.signingInfo == null) return false;
    return Arrays.equals(
        archive.signingInfo.getApkContentsSigners(),
        installed.signingInfo.getApkContentsSigners());
  }

  /** Sends one signed request and reads its text response. */
  private JSObject send(String method, String path, byte[] body, int readTimeoutMs)
      throws Exception {
    HttpURLConnection connection = connect(method, path, body, readTimeoutMs);
    try {
      int status = connection.getResponseCode();
      JSObject result = new JSObject();
      result.put("status", status);
      result.put(
          "body",
          read(status >= 400 ? connection.getErrorStream() : connection.getInputStream()));
      return result;
    } finally {
      connection.disconnect();
    }
  }

  /** Opens one signed request and writes its body; redirects are never followed. */
  private HttpURLConnection connect(String method, String path, byte[] body, int readTimeoutMs)
      throws Exception {
    long time = System.currentTimeMillis();
    byte[] nonceBytes = new byte[16];
    random.nextBytes(nonceBytes);
    StringBuilder nonce = new StringBuilder();
    for (byte item : nonceBytes) nonce.append(String.format("%02x", item));
    Signature signer = Signature.getInstance("SHA256withECDSA");
    signer.initSign(privateKey());
    signer.update(
        SignedRequest.signedText(method, path, time, nonce.toString(), body)
            .getBytes(StandardCharsets.UTF_8));
    HttpURLConnection connection =
        (HttpURLConnection) new URL(BuildConfig.CC_PUBLIC_URL + path).openConnection();
    try {
      connection.setInstanceFollowRedirects(false);
      connection.setConnectTimeout(15_000);
      connection.setReadTimeout(readTimeoutMs);
      connection.setRequestMethod(method);
      connection.setRequestProperty("X-CC-Device", SignedRequest.deviceId(spki()));
      connection.setRequestProperty("X-CC-Time", Long.toString(time));
      connection.setRequestProperty("X-CC-Nonce", nonce.toString());
      connection.setRequestProperty(
          "X-CC-Signature", Base64.getEncoder().encodeToString(signer.sign()));
      if ("POST".equals(method)) {
        connection.setDoOutput(true);
        // Streams an attachment upload instead of buffering a second copy.
        connection.setFixedLengthStreamingMode(body.length);
        connection.setRequestProperty("Content-Type", "application/json");
        try (OutputStream out = connection.getOutputStream()) {
          out.write(body);
        }
      }
      return connection;
    } catch (Exception error) {
      connection.disconnect();
      throw error;
    }
  }

  private static String read(InputStream input) throws Exception {
    if (input == null) return "";
    try (InputStream stream = input) {
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] buffer = new byte[16384];
      int count;
      while ((count = stream.read(buffer)) != -1) {
        if (out.size() + count > MAX_RESPONSE_BYTES) throw new IllegalStateException("Too large");
        out.write(buffer, 0, count);
      }
      return out.toString(StandardCharsets.UTF_8.name());
    }
  }

  private synchronized PrivateKey privateKey() throws Exception {
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    if (!store.containsAlias(KEY_ALIAS)) createKey();
    return (PrivateKey) store.getKey(KEY_ALIAS, null);
  }

  private byte[] spki() throws Exception {
    privateKey();
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    return store.getCertificate(KEY_ALIAS).getPublicKey().getEncoded();
  }

  /** Creates the phone's key in StrongBox when the phone has it, else in the TEE. */
  private static void createKey() throws Exception {
    try {
      generate(true);
    } catch (StrongBoxUnavailableException error) {
      generate(false);
    }
  }

  private static void generate(boolean strongBox) throws Exception {
    KeyPairGenerator generator =
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
    KeyGenParameterSpec.Builder spec =
        new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256);
    if (strongBox) spec.setIsStrongBoxBacked(true);
    generator.initialize(spec.build());
    generator.generateKeyPair();
  }
}
