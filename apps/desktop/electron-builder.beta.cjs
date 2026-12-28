/**
 * In-house beta. Its own app id, name, install folder, data folder and update source, so that it
 * can sit next to the original Drift and neither replaces the other.
 *
 *   npm run dist:beta:win        installer in release-beta/ (nothing is published)
 *
 * Optional, when building:
 *   DRIFT_UPDATE_URL     https address (or http in the own network) of a folder with the installer
 *                        and latest.yml. Without it the app looks at the releases of UPDATE_REPO.
 *   DRIFT_EXTERNAL_OFF   connections to turn off for everybody: updates,creatures
 */
const path = require("node:path");
const base = require("./package.json");

/**
 * To make the uninstaller, electron-builder starts a small unsigned program it has just built.
 * Windows does not allow that where Smart App Control or a policy of the organisation is on. Then
 * the uninstaller is read out of that program instead, which electron-builder does on macOS anyway.
 */
if (process.platform === "win32") {
  const { WineVmManager } = require("app-builder-lib/out/vm/WineVm");
  const { UninstallerReader } = require("app-builder-lib/out/targets/nsis/nsisUtil");
  const run = WineVmManager.prototype.exec;
  WineVmManager.prototype.exec = async function (file, args, options) {
    try {
      return await run.call(this, file, args, options);
    } catch (err) {
      if (err.code !== "UNKNOWN" && err.code !== "EACCES") throw err;
      console.log("  • Windows does not start the unsigned stub; reading the uninstaller out of it");
      await UninstallerReader.exec(file, path.join(path.dirname(file), `${path.basename(file, "exe")}__uninstaller.exe`));
      return "";
    }
  };
}

/** Counts up with every build that is handed out. */
const BETA = 12;
const NAME = "Drift Workspace";
const APP_ID = "app.drift.workspace.beta";
const updateUrl = (process.env.DRIFT_UPDATE_URL ?? "").trim();
/** Whose releases the app looks at, and the public half of the key their checksums are signed with (scripts/beta-sums.mjs). */
const UPDATE_REPO = "giljong/drift-app-giljong";
const UPDATE_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjJv+PlXme6kVQJWiMFZbC2pK8VBR1pbeq+Ft+A79ebtULjVdqs+BMu8SH/9TOWoKB5Er5Z3vibb1//czwF63cg==";
const externalOff = (process.env.DRIFT_EXTERNAL_OFF ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const notices = { from: "resources/THIRD-PARTY-NOTICES.txt", to: "THIRD-PARTY-NOTICES.txt" };

module.exports = {
  extends: "./electron-builder.yml",
  appId: APP_ID,
  productName: NAME,
  copyright: "Drift Workspace, based on Drift",
  directories: { output: "release-beta", buildResources: "resources/brand" },
  extraResources: [notices],
  extraMetadata: {
    name: "drift-workspace",
    productName: NAME,
    version: `${base.version}-beta.${BETA}`,
    drift: { appId: APP_ID, name: NAME, updateUrl, ...(updateUrl ? {} : { updateRepo: UPDATE_REPO, updateKey: UPDATE_KEY }), externalOff },
  },
  win: { executableName: "DriftWorkspace", },
  nsis: { shortcutName: NAME, uninstallDisplayName: `${NAME} \${version}`, deleteAppDataOnUninstall: false },
  artifactName: "Drift-Workspace-${version}-${os}-${arch}.${ext}",
  dmg: { artifactName: "Drift-Workspace-${version}-${os}-${arch}.${ext}" },
  // The original's release address must never end up in this build. Not a list: electron-builder
  // would add it to the list of the base file, and the first entry is where the app looks for updates.
  // Without an address of its own the app finds the right release by itself (electron/update-source.ts); this only
  // makes electron-builder write latest.yml.
  publish: { provider: "generic", url: updateUrl || `https://github.com/${UPDATE_REPO}/releases`, channel: "latest" },
  detectUpdateChannel: false,
};
