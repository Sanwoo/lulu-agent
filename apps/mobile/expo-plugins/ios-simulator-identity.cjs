const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { withXcodeProject } = require("expo/config-plugins");

// The frozen simulator package uses a fixed Keychain group. Device builds use their provisioning profile.
const simulatorIdentity = "LULU.com.lulu.app";
const simulatorEntitlements = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>application-identifier</key>
  <string>${simulatorIdentity}</string>
  <key>keychain-access-groups</key>
  <array><string>${simulatorIdentity}</string></array>
</dict>
</plist>
`;

module.exports = function withSimulatorIdentity(config) {
  return withXcodeProject(config, mod => {
    const project = mod.modResults;
    const target = project.getFirstTarget().firstTarget;
    const configurations = project.pbxXCConfigurationList()[target.buildConfigurationList].buildConfigurations;
    const entries = project.pbxXCBuildConfigurationSection();
    const relativePath = `${mod.modRequest.projectName}/Simulator.entitlements`;
    writeFileSync(join(mod.modRequest.platformProjectRoot, relativePath), simulatorEntitlements);
    for (const { value } of configurations) {
      const settings = entries[value].buildSettings;
      settings['"CODE_SIGN_ENTITLEMENTS[sdk=iphonesimulator*]"'] = `"${relativePath}"`;
    }
    return mod;
  });
};
