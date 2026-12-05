package com.chatscream.studio;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Local plugins must register BEFORE the bridge is created in
        // super.onCreate() — registerPlugin adds to the Bridge.Builder,
        // which is consumed when the bridge is built.
        registerPlugin(ChatscreamNativePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
