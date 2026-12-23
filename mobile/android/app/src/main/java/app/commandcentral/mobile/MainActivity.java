package app.commandcentral.mobile;

import android.os.Bundle;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

/** Hosts the bundled dashboard; all network access goes through CommandCentralPlugin. */
public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(CommandCentralPlugin.class);
    super.onCreate(savedInstanceState);
    // Without a usable WebView there is no page to ask.
    if (getBridge() != null) getOnBackPressedDispatcher().addCallback(this, closeDialogOrLeave());
  }

  /** Back closes the page's last opened dialog (`web/backButton.ts`) and leaves the app when none is open. */
  private OnBackPressedCallback closeDialogOrLeave() {
    return new OnBackPressedCallback(true) {
      @Override
      public void handleOnBackPressed() {
        getBridge()
            .getWebView()
            .evaluateJavascript(
                "window.commandCentralBack?.()",
                closed -> {
                  if (!"true".equals(closed)) moveTaskToBack(true);
                });
      }
    };
  }
}
