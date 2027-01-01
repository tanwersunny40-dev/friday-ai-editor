import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = process.cwd();
const gradlePath = resolve(root, "android/app/build.gradle");
const pluginSource = resolve(root, "android-native/FridayNativeEditorPlugin.java");
const javaDir = resolve(root, "android/app/src/main/java/com/friday/aieditor");
const pluginTarget = resolve(javaDir, "FridayNativeEditorPlugin.java");
const activityPath = resolve(javaDir, "MainActivity.java");

function requireFile(path, description) {
  if (!existsSync(path)) {
    throw new Error(`Required ${description} was not found: ${path}. Run "npx cap add android" before this script.`);
  }
}

requireFile(gradlePath, "Android app Gradle file");
requireFile(pluginSource, "Friday native plugin source");
requireFile(activityPath, "Capacitor MainActivity");

let gradle = readFileSync(gradlePath, "utf8");
const media3Dependencies = [
  "androidx.media3:media3-transformer",
  "androidx.media3:media3-effect",
  "com.google.mlkit:face-detection"
];
if (!media3Dependencies.every((dependency) => gradle.includes(dependency))) {
  const dependencyBlock = /dependencies\s*\{/;
  if (!dependencyBlock.test(gradle)) {
    throw new Error("Could not find app dependencies block in android/app/build.gradle; Media3 dependencies were not installed.");
  }
  gradle = gradle.replace(dependencyBlock, (match) => {
    const additions = media3Dependencies
      .filter((dependency) => !gradle.includes(dependency))
      .map((dependency) => `    implementation "${dependency}:${dependency.startsWith("com.google.mlkit") ? "16.1.7" : "1.9.0"}"`)
      .join("\n");
    return additions ? match + "\n" + additions : match;
  });
  writeFileSync(gradlePath, gradle);
}

mkdirSync(javaDir, { recursive: true });
copyFileSync(pluginSource, pluginTarget);

let activity = readFileSync(activityPath, "utf8");
const classPattern = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{/;
if (!classPattern.test(activity)) {
  throw new Error("Could not safely locate 'MainActivity extends BridgeActivity' in MainActivity.java. Native plugin registration was not changed.");
}

if (!activity.includes("import com.getcapacitor.BridgeActivity;")) {
  const packageLine = /^(package\s+[\w.]+;\s*)/m;
  if (!packageLine.test(activity)) {
    throw new Error("MainActivity.java has no recognizable package declaration; cannot add the Capacitor import safely.");
  }
  activity = activity.replace(packageLine, "$1\nimport com.getcapacitor.BridgeActivity;\n");
}

if (!activity.includes("import android.os.Bundle;")) {
  const bridgeImport = /import com\.getcapacitor\.BridgeActivity;\s*/;
  if (!bridgeImport.test(activity)) {
    throw new Error("Could not locate the BridgeActivity import to add android.os.Bundle.");
  }
  activity = activity.replace(bridgeImport, (match) => match + "import android.os.Bundle;\n");
}

if (!activity.includes("FridayNativeEditorPlugin.class")) {
  activity = activity.replace(
    classPattern,
    "public class MainActivity extends BridgeActivity {\n" +
      "    @Override\n" +
      "    public void onCreate(Bundle savedInstanceState) {\n" +
      "        registerPlugin(FridayNativeEditorPlugin.class);\n" +
      "        super.onCreate(savedInstanceState);\n" +
      "    }"
  );
}

if (!activity.includes("FridayNativeEditorPlugin.class") ||
    !activity.includes("registerPlugin(FridayNativeEditorPlugin.class);")) {
  throw new Error("Friday native plugin registration could not be verified in MainActivity.java.");
}
writeFileSync(activityPath, activity);

const updatedGradle = readFileSync(gradlePath, "utf8");
if (!media3Dependencies.every((dependency) => updatedGradle.includes(dependency))) {
  throw new Error("Media3 dependency verification failed after updating android/app/build.gradle.");
}
console.log("Friday native plugin copied, Media3 dependencies verified, and MainActivity registration verified.");
