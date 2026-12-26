import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = process.cwd();
const gradlePath = resolve(root, "android/app/build.gradle");
let gradle = readFileSync(gradlePath, "utf8");

const requiredDependencies = [
  'implementation "androidx.media3:media3-transformer:1.5.1"',
  'implementation "androidx.media3:media3-exoplayer:1.5.1"',
  'implementation "androidx.media3:media3-ui:1.5.1"',
  'implementation "androidx.media3:media3-effect:1.5.1"',
  'implementation "dev.ffmpegkit-maintained:ffmpeg-kit-full:8.1.9"',
  'implementation "com.google.mlkit:face-detection:16.1.7"'
];
const missingDependencies = requiredDependencies.filter((dependency) => !gradle.includes(dependency));
if (missingDependencies.length > 0) {
  const dependencyBlock = /dependencies\s*\{/;
  if (!dependencyBlock.test(gradle)) {
    throw new Error("Could not find app dependencies block in android/app/build.gradle");
  }
  gradle = gradle.replace(
    dependencyBlock,
    (match) => match + "\n    " + missingDependencies.join("\n    ")
  );
  writeFileSync(gradlePath, gradle);
}


// FFmpegKit 8.x requires Android API 24 or newer. Capacitor's generated
// Android project defaults to API 23, so raise the generated app minimum.
const variablesPath = resolve(root, "android/variables.gradle");
let variables = readFileSync(variablesPath, "utf8");
const minSdkPattern = /(minSdkVersion\s*=\s*)23\b/;
if (minSdkPattern.test(variables)) {
  variables = variables.replace(minSdkPattern, "$1" + "24");
  writeFileSync(variablesPath, variables);
} else if (!/minSdkVersion\s*=\s*(2[4-9]|[3-9][0-9])\b/.test(variables)) {
  throw new Error("Could not safely set Android minSdkVersion to 24 in android/variables.gradle");
}

const javaDir = resolve(root, "android/app/src/main/java/com/friday/aieditor");
mkdirSync(javaDir, { recursive: true });
copyFileSync(
  resolve(root, "android-native/FridayNativeEditorPlugin.java"),
  resolve(javaDir, "FridayNativeEditorPlugin.java")
);

const activityPath = resolve(javaDir, "MainActivity.java");
let activity = readFileSync(activityPath, "utf8");
if (!activity.includes("FridayNativeEditorPlugin")) {
  const importPattern = /import com\.getcapacitor\.BridgeActivity;\s*/;
  if (!importPattern.test(activity)) {
    throw new Error("Could not find Capacitor BridgeActivity import in generated MainActivity.java");
  }
  activity = activity.replace(
    importPattern,
    "import com.getcapacitor.BridgeActivity;\nimport android.os.Bundle;\n"
  );

  const classPattern = /public class MainActivity extends BridgeActivity\s*\{/;
  if (!classPattern.test(activity)) {
    throw new Error("Could not find generated MainActivity class declaration");
  }
  activity = activity.replace(
    classPattern,
    "public class MainActivity extends BridgeActivity {\n" +
      "    @Override\n" +
      "    public void onCreate(Bundle savedInstanceState) {\n" +
      "        registerPlugin(FridayNativeEditorPlugin.class);\n" +
      "        super.onCreate(savedInstanceState);\n" +
      "    }"
  );
  writeFileSync(activityPath, activity);
}

console.log("Installed Friday native Media3 and FFmpeg conversion plugin.");
