package app.commandcentral.mobile;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/** Hosts the bundled dashboard; all network access goes through CommandCentralPlugin. */
public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(CommandCentralPlugin.class);
    super.onCreate(savedInstanceState);
  }
}
