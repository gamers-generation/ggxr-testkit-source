// SPDX-License-Identifier: GPL-3.0-only
// Shared paths and environment for the android-* scripts. Nothing here changes the system: JAVA_HOME, ANDROID_HOME and
// friends are set only for the child processes these scripts start. The toolchain lives OUTSIDE the repo, by default in
// <repo>/../_ggxr-toolchain (override with GGXR_TOOLCHAIN).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const mobileDir = path.join(root, 'mobile');
export const androidDir = path.join(mobileDir, 'android');
export const toolchain = path.resolve(process.env.GGXR_TOOLCHAIN || path.join(root, '..', '_ggxr-toolchain'));
export const jdkHome = path.join(toolchain, 'jdk-21');
export const sdkRoot = path.join(toolchain, 'android-sdk');
export const exe = process.platform === 'win32' ? '.exe' : '';
export const bat = process.platform === 'win32' ? '.bat' : '';
export const javaBin = path.join(jdkHome, 'bin', `java${exe}`);
export const sdkmanager = path.join(sdkRoot, 'cmdline-tools', 'latest', 'bin', `sdkmanager${bat}`);
export const capCli = path.join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');

/** Environment for java / sdkmanager / gradle child processes. */
export function toolEnv(base = process.env) {
  const env = { ...base };
  env.JAVA_HOME = jdkHome;
  env.ANDROID_HOME = sdkRoot;
  env.ANDROID_SDK_ROOT = sdkRoot;
  // Debug keystore and AVDs go into the toolchain folder instead of %USERPROFILE%\.android.
  env.ANDROID_USER_HOME = path.join(toolchain, 'android-user');
  // Gradle distribution and Maven caches, also outside the repo and the user profile.
  env.GRADLE_USER_HOME = path.join(toolchain, 'gradle-home');
  const sep = process.platform === 'win32' ? ';' : ':';
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[key] = [path.join(jdkHome, 'bin'), path.join(sdkRoot, 'platform-tools'), env[key] ?? ''].join(sep);
  return env;
}

/** compileSdkVersion from the Capacitor project's variables.gradle (Capacitor 9: 37). */
export function compileSdk() {
  try {
    const m = /compileSdkVersion\s*=\s*(\d+)/.exec(readFileSync(path.join(androidDir, 'variables.gradle'), 'utf8'));
    return m ? Number(m[1]) : 37;
  } catch { return 37; }
}

/** What is installed; never touches the network. */
export function sdkState() {
  const api = compileSdk();
  const licenses = path.join(sdkRoot, 'licenses');
  return {
    jdk: existsSync(javaBin),
    cmdlineTools: existsSync(sdkmanager),
    licensesAccepted: existsSync(path.join(licenses, 'android-sdk-license')),
    platformTools: existsSync(path.join(sdkRoot, 'platform-tools')),
    // cmdline-tools 24+ names the platform android-<api>.0
    platform: existsSync(path.join(sdkRoot, 'platforms', `android-${api}`)) || existsSync(path.join(sdkRoot, 'platforms', `android-${api}.0`)),
    buildTools: existsSync(path.join(sdkRoot, 'build-tools')) && readdirSync(path.join(sdkRoot, 'build-tools')).length > 0,
    api,
  };
}

/** Bytes under a folder (follows no links). */
export function folderBytes(dir) {
  if (!existsSync(dir)) return 0;
  let n = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) n += statSync(p).size;
    }
  }
  return n;
}

export const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
