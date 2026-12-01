# Building the Native Vade Android APK (OnePlus Ace 5)

Vade includes a complete **Capacitor 8** native Android wrapper under `/android/` plus a custom **Android Storage Access Framework (`SafPdfPlugin`)** plugin that enables:

- **Zero-duplication reading of 400–500 MB textbooks** directly from your phone's storage via positional byte-range streaming.
- **Persistable read+write permissions** across app restarts.
- **Direct in-place PDF annotation saving** (writes standard ISO 32000 `/Highlight`, `/Underline`, `/Ink`, and `/Text` annotations back into your original `.pdf` file so Xodo, Adobe, and Preview show every mark natively).

---

## Option A: Build & Publish a GitHub Release in the Cloud (~2 Minutes)

1. Push this project to your **GitHub** repository (via AI Studio's **Save to GitHub** button or `git push`).
2. To automatically build **`Vade-v1.7.0.apk`** and publish it under your repo's **Releases** tab, choose either:
   - **Automatic on push:** Whenever `package.json` has a new version (e.g. `1.7.0`), pushing to `main` builds and publishes that release automatically.
   - **One-click in GitHub:** Open **Actions → Build & Release Vade Android APK → Run workflow**, enter `v1.7.0` in **release_tag**, and click **Run workflow**.
   - **Git tag push:**
     ```bash
     git tag v1.7.0
     git push origin v1.7.0
     ```
3. Once the workflow finishes, open your repo's **Releases** page, download **`Vade-v1.7.0.apk`** onto your Android device, and tap to install.

---

## Seamless In-Place APK Upgrades (Fixing Signature Conflicts)

Android only allows updating an installed APK in place when the new APK is signed with the **exact same signing certificate** (and has a higher `versionCode`). Without a persistent keystore, each GitHub Actions runner generates a fresh random debug key, causing Android to reject updates with a signature conflict.

### One-Time Setup (~1 Minute)

1. **Generate your personal signing keystore once** (keep this `.jks` file backed up safely — never commit it to Git):
   ```bash
   keytool -genkeypair -v \
     -keystore vade-release.jks \
     -keyalg RSA -keysize 2048 -validity 10000 \
     -alias vade
   ```
2. **Base64-encode the keystore file:**
   - **macOS:** `base64 -i vade-release.jks | pbcopy`
   - **Linux:** `base64 -w 0 vade-release.jks`
   - **Windows (PowerShell):** `[Convert]::ToBase64String([IO.File]::ReadAllBytes("vade-release.jks")) | Set-Clipboard`
3. **Add 4 Repository Secrets in GitHub** (**Settings → Secrets and variables → Actions → New repository secret**):
   - `ANDROID_KEYSTORE_BASE64` — the Base64 string from step 2
   - `ANDROID_KEYSTORE_PASSWORD` — the keystore password you chose
   - `ANDROID_KEY_ALIAS` — `vade`
   - `ANDROID_KEY_PASSWORD` — the key password you chose (usually the same as the keystore password)
4. **One-time migration on your phone:** Export a Vade JSON backup first, uninstall the old debug-signed APK **one last time**, install your new persistently signed `Vade-v1.7.0.apk`, and restore your backup. Every future release (`v1.7.1`, `v1.8.0`, …) will now update cleanly in place without uninstalling or losing data.

---

## Option B: Build Locally with Android Studio or Gradle

**Prerequisites:** Node.js 20+, JDK 21, and Android Studio (Android SDK).

```bash
npm install
npm run android:sync
```

Then either:
- **Android Studio:** Run `npm run android:open`, wait for Gradle sync, and click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
- **Command Line (Signed Release APK):**
  ```bash
  export VADE_KEYSTORE_PATH="/path/to/vade-release.jks"
  export VADE_KEYSTORE_PASSWORD="your-keystore-password"
  export VADE_KEY_ALIAS="vade"
  export VADE_KEY_PASSWORD="your-key-password"
  cd android
  ./gradlew assembleRelease
  ```
  Your signed installable APK will be generated at:
  `android/app/build/outputs/apk/release/app-release.apk`

