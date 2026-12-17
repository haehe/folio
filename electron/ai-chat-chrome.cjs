const fsSync = require('node:fs');
const { spawn } = require('node:child_process');

function findChromiumExecutable(env = process.env, existsSync = fsSync.existsSync) {
  const platform = process.platform;
  const candidates =
    platform === 'win32'
      ? [
          env.ProgramFiles && `${env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
          env['ProgramFiles(x86)'] && `${env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
          env.LocalAppData && `${env.LocalAppData}\\Google\\Chrome\\Application\\chrome.exe`,
          env.ProgramFiles && `${env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
          env['ProgramFiles(x86)'] && `${env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
          env.LocalAppData && `${env.LocalAppData}\\Microsoft\\Edge\\Application\\msedge.exe`,
        ]
      : platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
          ]
        : [
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/microsoft-edge',
          ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

async function openChromeAppWindow({ url, shell, execPath = findChromiumExecutable(), spawnImpl = spawn } = {}) {
  if (typeof url !== 'string' || !url.trim()) throw new Error('缺少 AI 页面地址');
  if (!execPath) {
    await shell.openExternal(url);
    return { ok: true, mode: 'external', launched: true };
  }
  try {
    const child = spawnImpl(execPath, [`--app=${url}`, '--new-window'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, mode: 'chrome-app', launched: true };
  } catch {
    await shell.openExternal(url);
    return { ok: true, mode: 'external', launched: true };
  }
}

module.exports = {
  findChromiumExecutable,
  openChromeAppWindow,
};
