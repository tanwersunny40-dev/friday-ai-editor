import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = process.cwd();
const gradlePath = resolve(root, "android/app/build.gradle");
let gradle = readFileSync(gradlePath, "utf8");
if (!gradle.includes("androidx.media3:media3-transformer")) {
  const marker = /dependencies\s*\{/;
  if (!marker.test(gradle)) throw new Error("Could not find app dependencies block in android/app/build.gradle");
  gradle = gradle.replace(marker, (match) => match + '\n    implementation "androidx.media3:media3-transformer:1.5.1"\n    implementation "androidx.media3:media3-effect:1.5.1"
    implementation "dev.ffmpegkit-maintained:ffmpeg-kit-full:8.1.9"');
  writeFileSync(gradlePath, gradle);
}

const javaDir = resolve(root, "android/app/src/main/java/com/friday/aieditor");
mkdirSync(javaDir, { recursive: true });
copyFileSync(resolve(root, "android-native/FridayNativeEditorPlugin.java"), resolve(javaDir, "FridayNativeEditorPlugin.java"));

const activityPath = resolve(javaDir, "MainActivity.java");
let activity = readFileSync(activityPath, "utf8");
if (!activity.includes("FridayNativeEditorPlugin")) {
  activity = activity.replace(
    /import com\.getcapacitor\.BridgeActivity;\s*/,
    "import com.getcapacitor.BridgeActivity;\nimport android.os.Bundle;\n"
  );
  activity = activity.replace(
    /public class MainActivity extends BridgeActivity\s*\{/,
    "public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(FridayNativeEditorPlugin.class);\n        super.onCreate(savedInstanceState);\n    }"
  );
  writeFileSync(activityPath, activity);
}
console.log("Installed Friday's native Media3 plugin into the generated Capacitor Android project.");
