const { AndroidConfig, withAndroidManifest, withAppBuildGradle, withGradleProperties, withMainActivity } = require("expo/config-plugins");

// 发行包按 ABI 拆分：每个设备只下载自己需要的那一份原生库。
// 清单与 `scripts/android-abis.json` 共用，构建脚本注入的原生库与这里保持一致。
const ANDROID_ABIS = require("../scripts/android-abis.json");

module.exports = function withAndroidHost(config) {
  config = withMainActivity(config, mod => {
    const capture = "com.lulu.app.ScheduleBridge.captureIntent(intent)";
    const anchor = "  override fun onCreate(savedInstanceState: Bundle?) {";
    if (!mod.modResults.contents.includes(capture)) {
      if (!mod.modResults.contents.includes(anchor)) throw new Error("Cannot attach schedule intent handler to MainActivity");
      mod.modResults.contents = mod.modResults.contents.replace(anchor, `  override fun onNewIntent(intent: android.content.Intent) {
    ${capture}
    super.onNewIntent(intent)
  }

${anchor}`);
    }
    return mod;
  });
  config = withGradleProperties(config, mod => {
    const properties = {
      "expo.useLegacyPackaging": "true",
      reactNativeArchitectures: ANDROID_ABIS.join(","),
    };
    mod.modResults = mod.modResults.filter(item => item.type !== "property" || !Object.hasOwn(properties, item.key));
    for (const [key, value] of Object.entries(properties)) {
      mod.modResults.push({ type: "property", key, value });
    }
    return mod;
  });
  config = withAppBuildGradle(config, mod => {
    let contents = mod.modResults.contents;
    const signingPath = 'providers.environmentVariable("LULU_ANDROID_SIGNING_PROPERTIES").orNull';
    const unsignedBuild = 'providers.environmentVariable("LULU_ANDROID_UNSIGNED").orNull == "1"';
    const signingConfigs = "    signingConfigs {";
    const releaseSigning = /(^        release \{[\s\S]*?^            )signingConfig signingConfigs\.debug/m;
    if (!contents.includes(signingPath)) {
      if (!contents.includes(signingConfigs) || !releaseSigning.test(contents)) {
        throw new Error("Cannot configure release signing in the generated Android app Gradle file");
      }
      contents = contents.replace(signingConfigs, `    def signingPath = ${signingPath}
    def unsignedBuild = ${unsignedBuild}
    signingConfigs {
        if (signingPath != null) {
            release {
                def credentials = new Properties()
                def properties = file(signingPath)
                properties.withInputStream { credentials.load(it) }
                storeFile properties.parentFile.toPath().resolve(credentials.getProperty("storeFile")).normalize().toFile()
                storePassword credentials.getProperty("storePassword")
                keyAlias credentials.getProperty("keyAlias")
                keyPassword credentials.getProperty("keyPassword")
            }
        }`).replace(releaseSigning, `$1if (signingPath != null) {
                signingConfig signingConfigs.release
            } else if (!unsignedBuild) {
                signingConfig signingConfigs.debug
            }`)
    }
    // `reactNativeArchitectures` 只作用于 RN/Expo 自己的 NDK 构建；预编译 AAR 里带的
    // 其它 ABI 仍会进包。`abiFilters` 才是对全部依赖生效的那道约束。
    if (!contents.includes("abiFilters")) {
      const defaultConfig = "    defaultConfig {";
      if (!contents.includes(defaultConfig)) throw new Error("Cannot configure Android ABI filters in the generated Gradle file");
      const filters = ANDROID_ABIS.map(abi => `"${abi}"`).join(", ");
      contents = contents.replace(defaultConfig, `${defaultConfig}
        ndk { abiFilters ${filters} }`);
    }
    mod.modResults.contents = contents;
    return mod;
  });
  return withAndroidManifest(config, mod => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$["android:usesCleartextTraffic"] = "false";
    application.$["android:networkSecurityConfig"] = "@xml/lulu_network_security";
    const service = "com.lulu.app.ScheduleKeepAliveService";
    const receiver = "com.lulu.app.ScheduleAlarmReceiver";
    application.service = [...(application.service ?? []).filter(item => item.$["android:name"] !== service), {
      $: { "android:name": service, "android:exported": "false", "android:foregroundServiceType": "dataSync" },
    }];
    application.receiver = [...(application.receiver ?? []).filter(item => item.$["android:name"] !== receiver), {
      $: { "android:name": receiver, "android:exported": "false" },
    }];
    return mod;
  });
};
