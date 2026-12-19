import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ANDROID_STAFF = path.join(ROOT, 'android-staff');
const RELEASE_DIR = path.join(ANDROID_STAFF, 'release-builds');

const mode = (process.argv[2] || 'aab').toLowerCase(); // 'aab' | 'apk'
const target = (process.argv[3] || 'all').toLowerCase(); // 'waiter' | 'kitchen-in' | 'all'

function resolveJavaHome() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  const userProfile = process.env.USERPROFILE || process.env.HOME || '';
  if (userProfile) {
    const jdksDir = path.join(userProfile, '.jdks');
    if (fs.existsSync(jdksDir)) {
      const entries = fs.readdirSync(jdksDir).sort().reverse();
      for (const e of entries) candidates.push(path.join(jdksDir, e));
    }
  }
  candidates.push('C:\\Program Files\\Android\\Android Studio\\jbr');
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Android Studio', 'jbr'));
  }
  for (const c of candidates) {
    const bin = process.platform === 'win32' ? path.join(c, 'bin', 'java.exe') : path.join(c, 'bin', 'java');
    if (c && fs.existsSync(bin)) return c;
  }
  return process.env.JAVA_HOME || '';
}

function resolveAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : ''
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

function readAppVersion() {
  const gradleFile = path.join(ANDROID_STAFF, 'app', 'build.gradle.kts');
  const raw = fs.readFileSync(gradleFile, 'utf8');
  const m = raw.match(/versionName\s*=\s*"([^"]+)"/);
  return m ? m[1] : '1.0.0';
}

function findOutputArtifact(dir, ext) {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter(f => f.endsWith(ext) && !f.includes('unsigned'));
  if (files.length === 0) {
    const fallback = fs.readdirSync(dir).filter(f => f.endsWith(ext));
    return fallback.length > 0 ? path.join(dir, fallback[0]) : null;
  }
  return path.join(dir, files[0]);
}

const javaHome = resolveJavaHome();
const androidHome = resolveAndroidSdk();
const version = readAppVersion();

const targets = target === 'all' ? ['waiter', 'kitchen-in'] : [target];
const tasks = [];

for (const t of targets) {
  if (t === 'waiter') {
    tasks.push(mode === 'apk' ? ':app:assembleWaiterRelease' : ':app:bundleWaiterRelease');
  } else if (t === 'kitchen-in' || t === 'kitchenin') {
    tasks.push(mode === 'apk' ? ':app:assembleKitchenInRelease' : ':app:bundleKitchenInRelease');
  } else {
    console.error(`Unknown target "${t}". Use waiter, kitchen-in, or all.`);
    process.exit(1);
  }
}

const gradlew = process.platform === 'win32'
  ? path.join(ANDROID_STAFF, 'gradlew.bat')
  : path.join(ANDROID_STAFF, 'gradlew');

const env = {
  ...process.env,
  ...(javaHome ? { JAVA_HOME: javaHome } : {}),
  ...(androidHome ? { ANDROID_HOME: androidHome, ANDROID_SDK_ROOT: androidHome } : {})
};

console.log(`Building ${tasks.join(' ')} (version v${version})...`);
const spawnArgs = [...tasks, '--no-daemon', '--console=plain'];
const res = process.platform === 'win32'
  ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', gradlew, ...spawnArgs], {
      cwd: ANDROID_STAFF,
      env,
      stdio: 'inherit'
    })
  : spawnSync(gradlew, spawnArgs, {
      cwd: ANDROID_STAFF,
      env,
      stdio: 'inherit'
    });

if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

fs.mkdirSync(RELEASE_DIR, { recursive: true });

for (const t of targets) {
  const isWaiter = t === 'waiter';
  const flavorDir = isWaiter ? 'waiter' : 'kitchenIn';
  const slug = isWaiter ? 'smm-waiter' : 'smm-kitchen-in';
  const ext = mode === 'apk' ? '.apk' : '.aab';
  const sourceDir = mode === 'apk'
    ? path.join(ANDROID_STAFF, 'app', 'build', 'outputs', 'apk', flavorDir, 'release')
    : path.join(ANDROID_STAFF, 'app', 'build', 'outputs', 'bundle', `${flavorDir}Release`);
  const srcFile = findOutputArtifact(sourceDir, ext);
  if (!srcFile) {
    console.error(`Expected ${ext} output missing in ${sourceDir}`);
    process.exit(1);
  }
  const destFile = path.join(RELEASE_DIR, `${slug}-v${version}${ext}`);
  fs.copyFileSync(srcFile, destFile);
  const sizeKb = (fs.statSync(destFile).size / 1024).toFixed(1);
  console.log(`✔ Ready: ${path.relative(ROOT, destFile)} (${sizeKb} KB)`);
}
