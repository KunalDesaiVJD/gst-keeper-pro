// electron-builder configuration for GST Keeper Helper (0.2.0+: the extension built in).
// No address, owner or secret is written here: GitHub publishing takes the
// repository from the git remote (or GITHUB_REPOSITORY in Actions) and the
// token from GH_TOKEN. Code signing is off unless a certificate is given
// (WIN_CSC_LINK / CSC_LINK); editing the .exe (icon, version) needs rcedit,
// which runs on Windows (HELPER_EDIT_EXE=1 in the release workflow), not on Linux.
const { execSync } = require('node:child_process');

/** owner/repo for GitHub Releases: GITHUB_REPOSITORY in Actions, else the git remote. */
function githubRepo() {
  let slug = process.env.GITHUB_REPOSITORY || '';
  if (!slug) {
    try {
      const url = execSync('git config --get remote.origin.url', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
      if (m) slug = `${m[1]}/${m[2]}`;
    } catch { /* not a git checkout */ }
  }
  const [owner, repo] = slug.split('/');
  return owner && repo ? { owner, repo } : null;
}
const gh = githubRepo();

const sign = !!(process.env.WIN_CSC_LINK || process.env.CSC_LINK);
const editExe = sign || process.env.HELPER_EDIT_EXE === '1';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.gstkeeper.helper',
  productName: 'GST Keeper Helper',
  executableName: 'GST Keeper Helper',
  copyright: 'GST Keeper',
  directories: { output: 'release', buildResources: 'build' },
  files: ['dist/**/*', '!dist/test/**', 'package.json'],
  // The GST Keeper Chrome extension, unchanged, run inside the Helper
  // (resources/extension). HELPER_EXTENSION_DIR may point at a firm's own
  // build from scripts/build-extension.mjs; by default the repository's copy.
  extraResources: [
    { from: process.env.HELPER_EXTENSION_DIR || '../extension', to: 'extension', filter: ['**/*', '!test/**', '!*.md'] },
  ],
  asar: true,
  win: {
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'zip', arch: ['x64'] },
    ],
    icon: 'build/icon.png',
    signAndEditExecutable: editExe,
    artifactName: 'GSTKeeperHelper-${version}-win-${arch}.${ext}',
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    artifactName: 'GSTKeeperHelper-Setup.exe',
    deleteAppDataOnUninstall: false,
  },
  // With no repository known the app simply has no update feed (the check fails quietly).
  publish: gh ? [{ provider: 'github', ...gh, releaseType: 'release', tagNamePrefix: 'helper-v' }] : null,
};
