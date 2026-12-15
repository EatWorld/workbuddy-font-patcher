#!/usr/bin/env node
/**
 * WorkBuddy 字体 & 配色补丁工具（通用版 v5.0）
 * 把 WorkBuddy 桌面端界面字体改成你指定的任意字体，并可切换为 Claude 暖色配色。
 * （先确保字体已安装到系统）
 *
 * 用法：
 *   node workbuddy-font-patcher.js "字体名"      换字体 + 配色（例如：node workbuddy-font-patcher.js "仓耳今楷03"）
 *   node workbuddy-font-patcher.js              不带参数，交互输入
 *   node workbuddy-font-patcher.js check        只体检，不做任何修改
 *   node workbuddy-font-patcher.js restore      总还原（asar + unpacked + exe + manifest 全部恢复官方原样）
 *   node workbuddy-font-patcher.js auto         更新后一键恢复（用记住的设置，无交互）
 *   node workbuddy-font-patcher.js dry "字体名"  试运行，生成 app.asar.new 但不替换原文件
 *
 * 说明：
 *   - 零第三方依赖，纯 Node.js 实现（不需要 npm install）。
 *   - 必须先完全退出 WorkBuddy 再运行本脚本，否则文件被占用、且要重启才生效。
 *   - 改的是"界面 UI 字体"（正文、对话、侧边栏等）；代码/等宽字体不受影响。
 *   - WorkBuddy 升级更新后修改会被覆盖，重新跑一次 auto 即可恢复。
 *
 * v5.0 变更（全面适配 WorkBuddy 5.13+ 多版本目录与混合打包架构）：
 *   - 适配新版多版本安装布局（versions/<ver>/WorkBuddy-app.exe + versions/<ver>/resources/app.asar），
 *     自动读取 activation.record 识别当前激活版本，并向下兼容老版本平铺目录。
 *   - 彻底解决 v4.0/v4.1 解包文件白屏问题：统一处理 packed + unpacked 混合资源——
 *     修改 unpacked 磁盘文件的同时，重算其 SHA256 integrity 与 size 写回 app.asar header，
 *     并关闭 WorkBuddy-app.exe 的 EnableEmbeddedAsarIntegrityValidation 开关。
 *   - 自动同步更新 resources/install-manifest.json 中 exe 与 app.asar 的 sha256/size（改前备份），
 *     防止启动器或修复程序误判损坏而自动还原。
 *   - 字体规则新增显式匹配 --wb-font-family，覆盖新版设计 token 字体栈。
 *   - restore 升级为完整总还原：app.asar + app.asar.unpacked + WorkBuddy-app.exe + install-manifest.json。
 *
 * v4.1 变更：回滚 v4.0 单纯改磁盘文件的解包模式并加安全闸门（已在 v5.0 彻底解决）。
 * v4.0 变更：尝试适配 5.8.3 解包结构（未重算 header integrity 导致白屏，已在 v5.0 彻底修复）。
 * v3.3 变更：修正字体名判断（nid=16 浏览器用名优先），打补丁前自动校验字体名。
 * v3.1 变更：exe 备份加入内容哈希过期检测，防止还原退回旧版本；单一入口 wb-toolbox.bat。
 * v3.0 变更：自动关闭 Electron asar 完整性校验 fuse；新增 auto 一键恢复与总还原。
 * v2.0 变更：配色挂载点按内容特征识别（不认文件名）；加 !important；新增 check 体检。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const VERSION = '5.0';

// ==================== 1. 定位 WorkBuddy 的 app.asar 与主程序 ====================
function compareSemver(a, b) {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0, db = pb[i] || 0;
    if (da !== db) return db - da; // 降序：新版本在前
  }
  return String(b).localeCompare(String(a));
}

function findVersionedAsar(installRoot) {
  const versionsDir = path.join(installRoot, 'versions');
  if (!fs.existsSync(versionsDir)) return null;

  // 1) 优先读取 activation.record 中记录的当前激活版本
  const actFile = path.join(installRoot, 'activation.record');
  if (fs.existsSync(actFile)) {
    try {
      const lines = fs.readFileSync(actFile, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      for (const line of lines) {
        if (/^\d+\.\d+\.\d+/.test(line)) {
          const p = path.join(versionsDir, line, 'resources', 'app.asar');
          if (fs.existsSync(p)) return p;
        }
      }
    } catch (e) { /* ignore */ }
  }

  // 2) 扫描 versions/ 下包含 resources/app.asar 的最新版本目录
  try {
    const dirs = fs.readdirSync(versionsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort(compareSemver);
    for (const d of dirs) {
      const p = path.join(versionsDir, d, 'resources', 'app.asar');
      if (fs.existsSync(p)) return p;
    }
  } catch (e) { /* ignore */ }
  return null;
}

function findAppAsar() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const roots = [];
    if (process.env.LOCALAPPDATA) {
      roots.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'WorkBuddy'));
      roots.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Tencent CodeBuddy'));
    }
    roots.push(path.join(home, 'AppData', 'Local', 'Programs', 'WorkBuddy'));
    roots.push(path.join(home, 'AppData', 'Local', 'Programs', 'Tencent CodeBuddy'));

    const seen = new Set();
    for (const root of roots) {
      const norm = path.normalize(root).toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      if (!fs.existsSync(root)) continue;
      // 优先新版多版本目录（5.10+）
      const vAsar = findVersionedAsar(root);
      if (vAsar) return vAsar;
      // 回落旧版平铺目录（≤5.9）
      const flatAsar = path.join(root, 'resources', 'app.asar');
      if (fs.existsSync(flatAsar)) return flatAsar;
    }
    return null;
  }

  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push('/Applications/WorkBuddy.app/Contents/Resources/app.asar');
    candidates.push(path.join(home, 'Applications', 'WorkBuddy.app', 'Contents', 'Resources', 'app.asar'));
  } else {
    candidates.push('/opt/WorkBuddy/resources/app.asar');
    candidates.push('/opt/workbuddy/resources/app.asar');
    candidates.push(path.join(home, '.config', 'WorkBuddy', 'resources', 'app.asar'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

// 由 app.asar 路径反推真正的 Electron 主程序路径（新版为 versions/<ver>/WorkBuddy-app.exe）
function findExeFromAsar(asarPath) {
  const resDir = path.dirname(asarPath);       // .../resources
  const appRoot = path.dirname(resDir);        // .../versions/5.13.1 或 .../WorkBuddy
  if (process.platform === 'win32') {
    const baseName = path.basename(appRoot);
    const names = [
      'WorkBuddy-app.exe',
      'CodeBuddy-app.exe',
      'WorkBuddy.exe',
      'CodeBuddy.exe',
      baseName + '.exe',
    ];
    for (const n of names) {
      const p = path.join(appRoot, n);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  if (process.platform === 'darwin') {
    for (const n of ['WorkBuddy', 'CodeBuddy']) {
      const p = path.join(appRoot, 'MacOS', n);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  for (const n of ['workbuddy', 'WorkBuddy', 'codebuddy']) {
    const p = path.join(appRoot, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function detectInstallMeta(asarPath) {
  const resDir = path.dirname(asarPath);
  const appRoot = path.dirname(resDir);
  const parentName = path.basename(path.dirname(appRoot)).toLowerCase();
  const isVersioned = parentName === 'versions';
  let appVersion = isVersioned ? path.basename(appRoot) : null;
  const manifestPath = path.join(resDir, 'install-manifest.json');
  if (!appVersion && fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m && m.appVersion) appVersion = m.appVersion;
    } catch (e) { /* ignore */ }
  }
  return {
    resDir,
    appRoot,
    unpackedRoot: path.join(resDir, 'app.asar.unpacked'),
    manifestPath: fs.existsSync(manifestPath) ? manifestPath : null,
    layout: isVersioned ? 'versioned' : 'flat',
    appVersion,
  };
}

// ==================== 1b. Electron fuse（asar 完整性校验开关）====================
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const FUSE_ASAR_INTEGRITY_INDEX = 4; // EnableEmbeddedAsarIntegrityValidation

function findFuseWire(exePath) {
  const fd = fs.openSync(exePath, 'r');
  const size = fs.statSync(exePath).size;
  const CHUNK = 8 * 1024 * 1024;
  const target = Buffer.from(FUSE_SENTINEL, 'ascii');
  let found = -1, pos = 0;
  try {
    while (pos < size) {
      const len = Math.min(CHUNK + target.length, size - pos);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      const i = buf.indexOf(target);
      if (i >= 0) { found = pos + i; break; }
      pos += CHUNK;
    }
  } finally { fs.closeSync(fd); }
  return found;
}

// 返回 true = 校验开启（改 asar 会打不开）；false = 已关闭；null = 无 fuse wire
function isAsarIntegrityOn(exePath) {
  try {
    const wire = findFuseWire(exePath);
    if (wire < 0) return null;
    const fd = fs.openSync(exePath, 'r');
    let ch;
    try {
      const b = Buffer.alloc(1);
      fs.readSync(fd, b, 0, 1, wire + FUSE_SENTINEL.length + 2 + FUSE_ASAR_INTEGRITY_INDEX);
      ch = String.fromCharCode(b[0]);
    } finally { fs.closeSync(fd); }
    return ch === '1';
  } catch (e) { return null; }
}

// ==================== 1c. 哈希、备份有效性检查、配置记忆 ====================
function fileHash(p, alg = 'md5') {
  const h = crypto.createHash(alg);
  const buf = Buffer.alloc(4 * 1024 * 1024);
  const fd = fs.openSync(p, 'r');
  try {
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// exe 备份是否已过期（排除仅 fuse 1 字节差异的情况：如果当前 exe 已关 fuse，
// 比较除 fuse 位外是否一致，或直接对比备份是否与官方升级后不匹配）
function isExeBackupStale(exePath) {
  const bak = exePath + '.backup';
  if (!fs.existsSync(bak)) return false;
  const s1 = fs.statSync(exePath).size, s2 = fs.statSync(bak).size;
  if (s1 !== s2) return true;
  // 若两者完全相同，肯定未过期
  if (fileHash(exePath) === fileHash(bak)) return false;
  // 若当前 exe 关了 fuse 而备份开着 fuse，只差那 1 个字节不算过期
  const wire = findFuseWire(exePath);
  if (wire >= 0 && isAsarIntegrityOn(exePath) === false && isAsarIntegrityOn(bak) === true) {
    const byteOff = wire + FUSE_SENTINEL.length + 2 + FUSE_ASAR_INTEGRITY_INDEX;
    const h1 = hashIgnoringByte(exePath, byteOff);
    const h2 = hashIgnoringByte(bak, byteOff);
    if (h1 === h2) return false;
  }
  return true;
}

function hashIgnoringByte(filePath, ignoreOff) {
  const h = crypto.createHash('md5');
  const CHUNK = 4 * 1024 * 1024;
  const buf = Buffer.alloc(CHUNK);
  const fd = fs.openSync(filePath, 'r');
  try {
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (n <= 0) break;
      if (ignoreOff >= pos && ignoreOff < pos + n) {
        const rel = ignoreOff - pos;
        if (rel > 0) h.update(buf.subarray(0, rel));
        h.update(Buffer.from([0]));
        if (rel + 1 < n) h.update(buf.subarray(rel + 1, n));
      } else {
        h.update(buf.subarray(0, n));
      }
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

// 确保 exe 备份与当前 exe 一致；返回 'created' | 'refreshed' | 'ok'
function ensureExeBackup(exePath) {
  const bak = exePath + '.backup';
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(exePath, bak);
    return 'created';
  }
  if (isExeBackupStale(exePath)) {
    fs.copyFileSync(exePath, bak);
    return 'refreshed';
  }
  return 'ok';
}

function configFile() {
  return path.join(__dirname, 'font-patcher-config.json');
}
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); }
  catch (e) { return {}; }
}
function saveConfig(obj) {
  try {
    fs.writeFileSync(configFile(), JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { /* 配置文件写不了不影响主流程 */ }
}

// ==================== 1d. install-manifest.json 同步 ====================
// 新版 WorkBuddy（5.13+）在 resources/install-manifest.json 里记录了
// WorkBuddy-app.exe 和 resources/app.asar 的 sha256 与 size。
// 改完文件后同步刷新这两项，避免自检/修复程序误判损坏并自动还原。
function syncInstallManifest(manifestPath, exePath, asarPath, appRoot) {
  if (!manifestPath || !fs.existsSync(manifestPath)) return { updated: [] };
  const bak = manifestPath + '.backup';
  let data;
  try {
    data = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { updated: [], error: e.message };
  }
  if (!data || !data.entries || typeof data.entries !== 'object') return { updated: [] };

  // 首次修改前备份原始 manifest；若版本已变则刷新备份
  let needBackup = !fs.existsSync(bak);
  if (!needBackup) {
    try {
      const oldBak = JSON.parse(fs.readFileSync(bak, 'utf8'));
      if (oldBak.appVersion !== data.appVersion) needBackup = true;
    } catch (e) { needBackup = true; }
  }
  if (needBackup) fs.copyFileSync(manifestPath, bak);

  const updated = [];
  const targets = [];
  if (exePath && fs.existsSync(exePath)) {
    targets.push({ key: path.relative(appRoot, exePath).replace(/\\/g, '/'), file: exePath });
  }
  if (asarPath && fs.existsSync(asarPath)) {
    targets.push({ key: path.relative(appRoot, asarPath).replace(/\\/g, '/'), file: asarPath });
  }
  for (const t of targets) {
    if (data.entries[t.key]) {
      data.entries[t.key].sha256 = fileHash(t.file, 'sha256');
      data.entries[t.key].size = fs.statSync(t.file).size;
      updated.push(t.key);
    }
  }
  if (updated.length > 0) {
    data.hashesRefreshedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
  return { updated };
}

// ==================== 1e. unpacked 备份路径管理 ====================
function unpackedBackupDirs(resDir) {
  const bakRoot = path.join(resDir, '.wb-patch-backup');
  return {
    bakRoot,
    bakUnpacked: path.join(bakRoot, 'unpacked'),
  };
}

function walkFiles(dir, out) {
  out = out || [];
  let items = [];
  try { items = fs.readdirSync(dir); } catch (e) { return out; }
  for (const it of items) {
    const p = path.join(dir, it);
    let st; try { st = fs.statSync(p); } catch (e) { continue; }
    if (st.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

function restoreUnpackedBackups(resDir, unpackedRoot) {
  const { bakRoot, bakUnpacked } = unpackedBackupDirs(resDir);
  let restored = 0;
  if (fs.existsSync(bakUnpacked)) {
    const files = walkFiles(bakUnpacked);
    for (const b of files) {
      const rel = path.relative(bakUnpacked, b);
      const dst = path.join(unpackedRoot, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(b, dst);
      restored++;
    }
  }
  // 兼容清理 v4.0 遗留的 .wb-patch-backup/renderer 目录
  const legacyRenderer = path.join(bakRoot, 'renderer');
  if (fs.existsSync(legacyRenderer)) {
    const files = walkFiles(legacyRenderer);
    for (const b of files) {
      const rel = path.relative(legacyRenderer, b);
      const dst = path.join(unpackedRoot, 'renderer', rel);
      if (fs.existsSync(path.dirname(dst))) {
        fs.copyFileSync(b, dst);
        restored++;
      }
    }
  }
  if (fs.existsSync(bakRoot)) {
    try { fs.rmSync(bakRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  return restored;
}

// ==================== 2. asar 读写（自包含实现，零依赖）====================
function openAsar(file) {
  const fd = fs.openSync(file, 'r');
  const sizeBuf = Buffer.alloc(8);
  fs.readSync(fd, sizeBuf, 0, 8, 0);
  const headerBufLen = sizeBuf.readUInt32LE(4);
  const headerBuf = Buffer.alloc(headerBufLen);
  fs.readSync(fd, headerBuf, 0, headerBufLen, 8);
  const jsonLen = headerBuf.readUInt32LE(4);
  const header = JSON.parse(headerBuf.toString('utf8', 8, 8 + jsonLen));
  return { file, fd, header, dataStart: 8 + headerBufLen };
}

function closeAsar(h) { try { fs.closeSync(h.fd); } catch (e) { /* ignore */ } }

function listEntries(h) {
  const out = [];
  (function walk(node, p) {
    if (node.files) { for (const n of Object.keys(node.files)) walk(node.files[n], p + '/' + n); }
    else out.push({ path: p.replace(/^\//, ''), node });
  })(h.header, '');
  return out;
}

function readEntry(h, node) {
  if (node.unpacked) return null;
  const buf = Buffer.alloc(node.size);
  if (node.size > 0) fs.readSync(h.fd, buf, 0, node.size, h.dataStart + parseInt(node.offset, 10));
  return buf;
}

function readEntryOrUnpacked(h, e, unpackedRoot) {
  if (!e.node.unpacked) return readEntry(h, e.node);
  const p = path.join(unpackedRoot, ...e.path.split('/'));
  if (!fs.existsSync(p)) return null;
  try { return fs.readFileSync(p); } catch (err) { return null; }
}

function serializeHeader(headerObj) {
  const jsonStr = JSON.stringify(headerObj);
  const jsonLen = Buffer.byteLength(jsonStr, 'utf8');
  const pad = (4 - (jsonLen % 4)) % 4;
  const payloadSize = 4 + jsonLen + pad;
  const headerBuf = Buffer.alloc(4 + payloadSize);
  headerBuf.writeUInt32LE(payloadSize, 0);
  headerBuf.writeUInt32LE(jsonLen, 4);
  headerBuf.write(jsonStr, 8, 'utf8');
  const sizeBuf = Buffer.alloc(8);
  sizeBuf.writeUInt32LE(4, 0);
  sizeBuf.writeUInt32LE(headerBuf.length, 4);
  return { sizeBuf, headerBuf };
}

function calcIntegrity(buf) {
  const BLOCK = 4 * 1024 * 1024;
  const fileHashObj = crypto.createHash('SHA256');
  const blocks = [];
  for (let i = 0; i < buf.length; i += BLOCK) {
    const b = buf.slice(i, i + BLOCK);
    blocks.push(crypto.createHash('SHA256').update(b).digest('hex'));
    fileHashObj.update(b);
  }
  if (buf.length === 0) blocks.push(crypto.createHash('SHA256').update('').digest('hex'));
  return { algorithm: 'SHA256', hash: fileHashObj.digest('hex'), blockSize: BLOCK, blocks };
}

function setInHeader(root, filePath, node) {
  const parts = filePath.split('/');
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const name = parts[i];
    if (!dir[name]) dir[name] = { files: {} };
    dir = dir[name].files;
  }
  dir[parts[parts.length - 1]] = node;
}

// ==================== 3. 字体补丁规则 ====================
// F 形如：'"仓耳今楷03", '
function makePatcher(F) {
  return function patchFont(s) {
    s = s.replace(/(--(?:default|vscode|wb)-font-family\s*:\s*)/g, '$1' + F);
    s = s.replace(/(var\(--vscode-font-family,\s*)/g, '$1' + F);
    s = s.replace(/(font-family\s*:\s*)(?="PingFang SC"|'PingFang SC'|PingFang SC|-apple-system|BlinkMacSystemFont|system-ui|"Segoe UI"|'Segoe UI'|Roboto|"Helvetica Neue"|'Helvetica Neue'|sans-serif)/g, '$1' + F);
    return s;
  };
}

function parseFontName(input) {
  const names = String(input).split(/[,，;；]/).map(s => s.trim()).filter(Boolean);
  if (names.length === 0) throw new Error('字体名不能为空');
  return names.map(n => '"' + n.replace(/"/g, '') + '"').join(', ') + ', ';
}

// ==================== 3b. 字体名有效性校验 ====================
function findInstalledFontNames() {
  const dirs = [];
  if (process.platform === 'win32') {
    dirs.push('C:\\Windows\\Fonts');
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
    }
  } else if (process.platform === 'darwin') {
    dirs.push('/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts'), '/System/Library/Fonts');
  } else {
    dirs.push('/usr/share/fonts', path.join(os.homedir(), '.local', 'share', 'fonts'));
  }

  const fam1 = new Set(), fam16 = new Set();
  for (const dir of dirs) {
    let files = [];
    try { files = fs.readdirSync(dir); } catch (e) { continue; }
    for (const f of files) {
      if (!/\.(ttf|otf)$/i.test(f)) continue;
      try {
        const p = path.join(dir, f);
        if (fs.statSync(p).size > 120 * 1024 * 1024) continue;
        const buf = fs.readFileSync(p);
        const tag = buf.toString('latin1', 0, 4);
        if (!(tag === 'OTTO' || tag === 'true' || tag === 'typ1' || buf.readUInt32BE(0) === 0x00010000)) continue;
        const numTables = buf.readUInt16BE(4);
        let nameOff = -1;
        for (let i = 0; i < numTables; i++) {
          const rec = 12 + i * 16;
          if (rec + 16 > buf.length) break;
          if (buf.toString('latin1', rec, rec + 4) === 'name') { nameOff = buf.readUInt32BE(rec + 8); break; }
        }
        if (nameOff < 0) continue;
        const count = buf.readUInt16BE(nameOff + 2);
        const strOff = buf.readUInt16BE(nameOff + 4);
        for (let i = 0; i < count; i++) {
          const r = nameOff + 6 + i * 12;
          if (r + 12 > buf.length) break;
          const pid = buf.readUInt16BE(r), nid = buf.readUInt16BE(r + 6);
          const len = buf.readUInt16BE(r + 8), off = buf.readUInt16BE(r + 10);
          if (nid !== 1 && nid !== 16) continue;
          const s = buf.slice(nameOff + strOff + off, nameOff + strOff + off + len);
          let t;
          if (pid === 3 || pid === 0) { const sw = Buffer.from(s); if (sw.length % 2) continue; sw.swap16(); t = sw.toString('utf16le'); }
          else t = s.toString('latin1');
          t = (t || '').replace(/\0/g, '').trim();
          if (!t || t.length >= 80) continue;
          (nid === 16 ? fam16 : fam1).add(t);
        }
      } catch (e) { /* 单个字体读失败不影响整体 */ }
    }
  }
  return { fam1, fam16 };
}

function verifyFontName(name) {
  const GENERIC = /^(sans-serif|serif|monospace|system-ui|cursive|fantasy|-apple-system|BlinkMacSystemFont|Segoe UI|PingFang SC|Microsoft YaHei|SimSun|KaiTi|Arial|Helvetica|Roboto|Tahoma|Verdana)$/i;
  if (GENERIC.test(name)) return { ok: true, known: true };

  const { fam1, fam16 } = findInstalledFontNames();
  if (fam16.has(name)) return { ok: true, known: true };
  if (fam1.has(name) && !fam16.has(name)) {
    let sug = '';
    const prefixes = [...fam16].filter(c => c.length > 1 && name.startsWith(c));
    if (prefixes.length) {
      sug = prefixes.sort((a, b) => b.length - a.length)[0];
    } else {
      const contained = [...fam16].filter(c => c.length > 1 && name.includes(c));
      if (contained.length) sug = contained.sort((a, b) => b.length - a.length)[0];
    }
    if (sug) return { ok: false, known: true, warn: '这是 GDI/注册表名，浏览器(Chromium)通常认不出，会静默回退默认字体', suggestion: sug };
    return { ok: false, known: true, warn: '这是 GDI/注册表名，浏览器可能认不出（未找到对应的浏览器用名，建议换一个）', suggestion: '' };
  }
  let sug = '';
  const base = name.replace(/\s+W0?\d+$/i, '').replace(/[-_]\s*W0?\d+$/i, '').trim();
  if (base && base !== name && (fam16.has(base) || fam1.has(base))) sug = base;
  else {
    const prefixes = [...fam16].filter(c => c.length > 1 && name.startsWith(c));
    if (prefixes.length) sug = prefixes.sort((a, b) => b.length - a.length)[0];
    else {
      const norm = s => s.toLowerCase().replace(/[\s\-_]/g, '');
      const k = norm(name);
      const near = [...fam16].filter(c => norm(c).includes(k) || k.includes(norm(c)));
      if (near.length) sug = near.sort((a, b) => b.length - a.length)[0];
    }
  }
  return { ok: false, known: false, warn: '系统里找不到这个家族名（可能没装，或名字拼错）', suggestion: sug };
}

// 补丁标记：写进 index.html，用于识别"当前是否已被本工具改过"
const MARK = 'wb-font-patched';
const THEME_MARK = 'wb-claude-theme';

// ==================== 4. Claude Warm 配色 ====================
const CLAUDE_THEME_CSS = `
/* ${THEME_MARK} Claude Warm 配色覆盖（仅 light 主题，由 workbuddy-font-patcher 注入） */
body[data-vscode-theme-name="IDE Light"] {
  --wb-palette-brand-1: #f6ead6 !important;
  --wb-palette-brand-2: #edd9b3 !important;
  --wb-palette-brand-3: #e4c78f !important;
  --wb-palette-brand-4: #dbb56b !important;
  --wb-palette-brand-5: #d2a347 !important;
  --wb-palette-brand-7: #c98a2a !important;
  --wb-palette-brand-8: #b7791f !important;
  --wb-palette-brand-9: #9f6819 !important;
  --wb-palette-brand-10: #8a5e16 !important;
  --wb-palette-gray-1: #faf9f4 !important;
  --wb-palette-gray-2: #f5f3eb !important;
  --wb-palette-gray-3: #f0eee6 !important;
  --wb-palette-gray-4: #e9e4d6 !important;
  --wb-palette-gray-5: #ddd7c6 !important;
  --wb-palette-white-100: #f8f7f2 !important;
  --wb-palette-black-100: #49432f !important;
  --wb-brand-accent: #b7791f !important;
  --wb-brand-accent-bg: #f6ead6 !important;
  --wb-brand-icon-bg: #f6ead6 !important;
  --wb-brand-primary-subtle: rgba(183, 121, 31, 0.12) !important;
  --wb-brand-primary-deep: #8a5e16 !important;
  --wb-home-bg-primary: #f0eee6 !important;
  --wb-home-bg-secondary: #f8f7f2 !important;
  --wb-sidebar-bg: #f6f5ef !important;
  --vscode-editor-background: #f8f7f2 !important;
  --vscode-editor-foreground: #49432f !important;
}
`;

function isTokenCss(filePath, content) {
  return /^(?:renderer\/)?assets\/.*\.css$/.test(filePath) && /--wb-palette-brand-8\s*:/.test(content);
}

// ==================== 5. 检测当前状态（同时检查 packed + unpacked）====================
function detectPatched(h, entries, unpackedRoot) {
  const found = { font: false, theme: [], tokenFile: [], uiPacked: 0, uiUnpacked: 0 };
  const ih = entries.find(e => e.path === 'renderer/index.html');
  if (ih) {
    const b = readEntryOrUnpacked(h, ih, unpackedRoot);
    if (b && b.toString('utf8').includes(MARK)) found.font = true;
  }
  for (const e of entries) {
    if (!/^renderer\/.*\.(css|html)$/i.test(e.path)) continue;
    if (e.node.unpacked) found.uiUnpacked++;
    else found.uiPacked++;

    if (!/^renderer\/assets\/.*\.css$/.test(e.path)) continue;
    const b = readEntryOrUnpacked(h, e, unpackedRoot);
    if (!b) continue;
    const s = b.toString('utf8');
    const tag = e.node.unpacked ? e.path + ' [unpacked]' : e.path;
    if (isTokenCss(e.path, s)) found.tokenFile.push(tag);
    if (s.includes(THEME_MARK)) found.theme.push(tag);
  }
  return found;
}

// ==================== 6. 交互输入 ====================
function ask(question) {
  return new Promise(resolve => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, ans => { rl.close(); resolve(ans.trim()); });
  });
}

// ==================== 7. 主流程 ====================
(async function main() {
  const arg = process.argv[2] || '';
  const DRY = arg === 'dry';
  const fontArg = DRY ? (process.argv[3] || '') : arg;

  console.log('WorkBuddy 字体 & 配色补丁工具 v' + VERSION);
  console.log('----------------------------------------');

  const target = findAppAsar();
  if (!target) {
    console.error('✗ 没找到 WorkBuddy 的 app.asar，请确认 WorkBuddy 已安装。');
    process.exit(1);
  }
  const meta = detectInstallMeta(target);
  const exePath = findExeFromAsar(target);
  console.log('程序版本 :', (meta.appVersion || '未知') + (meta.layout === 'versioned' ? '（多版本目录结构）' : '（平铺目录结构）'));
  console.log('资源文件 :', target);
  if (exePath) console.log('主程序   :', exePath);

  const backup = target + '.backup';
  const { bakRoot, bakUnpacked } = unpackedBackupDirs(meta.resDir);

  // ---------- restore：总还原（asar + unpacked + exe + manifest 全部回到官方原样）----------
  if (arg === 'restore' || arg === 'restore-all') {
    const FORCE = process.argv.includes('--force') || process.argv.includes('-y');
    const exeBackup = exePath ? exePath + '.backup' : null;
    const manifestBackup = meta.manifestPath ? meta.manifestPath + '.backup' : null;
    const exeStale = (exePath && exeBackup && fs.existsSync(exeBackup)) ? isExeBackupStale(exePath) : false;

    console.log('\n===== 总还原 =====');
    console.log('将把 WorkBuddy 恢复成官方原样：');
    console.log('  1) app.asar        → ' + (fs.existsSync(backup) ? '官方原版（字体 / 配色还原）' : '无备份（跳过）'));
    console.log('  2) unpacked 资源   → ' + (fs.existsSync(bakRoot) ? '还原备份并清理临时目录' : '无需还原'));
    if (exeBackup && fs.existsSync(exeBackup) && !exeStale) {
      console.log('  3) ' + path.basename(exePath).padEnd(15) + ' → 官方原版（asar 校验开关恢复开启）');
    } else if (exeStale) {
      console.log('  3) ' + path.basename(exePath).padEnd(15) + ' → 跳过（备份是升级前的旧版本，还原会退回旧程序）');
    } else {
      console.log('  3) 主程序          → 无需还原（没有 exe 备份，说明没改过）');
    }
    if (manifestBackup && fs.existsSync(manifestBackup)) {
      console.log('  4) install-manifest→ 官方原版');
    }
    console.log('');

    if (!FORCE) {
      const ok = await ask('确定还原吗？(y/n)：');
      if (!ok || !ok.toLowerCase().startsWith('y')) { console.log('已取消，未做任何修改。'); process.exit(0); }
    }

    let anythingDone = false;

    // 1) 还原 app.asar
    if (fs.existsSync(backup)) {
      try {
        fs.copyFileSync(backup, target);
        console.log('✓ app.asar 已还原为官方原版');
        anythingDone = true;
      } catch (e) {
        console.error('✗ 还原 app.asar 失败: ' + e.code + ' - ' + e.message);
        if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
          console.error('  请【完全退出 WorkBuddy】后重试（右下角托盘图标右键 → 退出）。');
        }
        process.exit(1);
      }
    }

    // 2) 还原 unpacked 资源
    if (fs.existsSync(bakRoot)) {
      try {
        const cnt = restoreUnpackedBackups(meta.resDir, meta.unpackedRoot);
        console.log('✓ 已还原 ' + cnt + ' 个 unpacked 资源文件并清理备份目录');
        anythingDone = true;
      } catch (e) {
        console.error('✗ 还原 unpacked 资源失败: ' + e.message);
        process.exit(1);
      }
    }

    // 3) 还原主程序 exe
    if (exeStale) {
      console.log('· 跳过 exe 还原：备份是升级前的旧版本，当前 exe 就是官方原版。');
    } else if (exeBackup && fs.existsSync(exeBackup)) {
      try {
        fs.copyFileSync(exeBackup, exePath);
        console.log('✓ ' + path.basename(exePath) + ' 已还原为官方原版');
        anythingDone = true;
      } catch (e) {
        console.error('✗ 还原 ' + path.basename(exePath) + ' 失败: ' + e.code + ' - ' + e.message);
        if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
          console.error('  ⚠ 程序文件被占用，请【完全退出 WorkBuddy】后重新运行本还原。');
        }
        process.exit(1);
      }
    }

    // 4) 还原 install-manifest.json
    if (manifestBackup && fs.existsSync(manifestBackup)) {
      try {
        fs.copyFileSync(manifestBackup, meta.manifestPath);
        console.log('✓ install-manifest.json 已还原为官方原版');
        anythingDone = true;
      } catch (e) {
        console.error('✗ 还原 install-manifest.json 失败: ' + e.message);
      }
    }

    // 5) 清理配置里记住的选择
    try {
      const cfg = loadConfig();
      if (cfg.font || cfg.theme) {
        delete cfg.font; delete cfg.theme;
        saveConfig(cfg);
        console.log('✓ 已清除记住的字体 / 配色设置');
      }
    } catch (e) { /* 忽略 */ }

    if (!anythingDone) {
      console.log('\n· 没找到任何补丁备份，当前已经是官方原版状态。');
    } else {
      console.log('\n✓ 全部还原完成，现在 WorkBuddy 是 100% 官方原版状态。');
      console.log('  请重新打开 WorkBuddy。');
    }
    process.exit(0);
  }

  // ---------- 打开当前 asar，体检 ----------
  const cur = openAsar(target);
  const curEntries = listEntries(cur);
  const stat = detectPatched(cur, curEntries, meta.unpackedRoot);

  // ---------- check 模式 ----------
  if (arg === 'check') {
    console.log('\n===== 体检结果 =====');
    console.log('asar 大小      : ' + (fs.statSync(target).size / 1048576).toFixed(1) + ' MB');
    console.log('文件总数       : ' + curEntries.length + '（UI 样式：packed ' + stat.uiPacked + ' / unpacked ' + stat.uiUnpacked + '）');
    console.log('token 主文件   : ' + (stat.tokenFile.length ? stat.tokenFile.join(', ') : '❌ 未找到（配色会失效）'));
    console.log('字体补丁状态   : ' + (stat.font ? '✅ 已打补丁' : '— 未打补丁（官方原版）'));
    console.log('配色补丁状态   : ' + (stat.theme.length ? '✅ 已打补丁 → ' + stat.theme.join(', ') : '— 未打补丁（官方原版）'));
    console.log('asar 备份      : ' + (fs.existsSync(backup) ? '✅ 存在' : '— 未备份'));
    console.log('unpacked 备份  : ' + (fs.existsSync(bakUnpacked) ? '✅ 存在' : '— 未备份'));
    const fuseOn = exePath ? isAsarIntegrityOn(exePath) : null;
    console.log('asar 校验开关  : ' + (fuseOn === null ? '— 未检测到（无需处理）'
      : (fuseOn ? '❌ 开启中 → 改界面时脚本会自动关闭'
                : '✅ 已关闭 → 可以安全修改界面')));
    if (exePath) {
      const eb = exePath + '.backup';
      if (!fs.existsSync(eb)) console.log('exe 备份       : — 未备份');
      else console.log('exe 备份       : ' + (isExeBackupStale(exePath) ? '⚠ 存在但已过期（官方升级过，还原时会自动跳过）' : '✅ 有效'));
    }
    if (meta.manifestPath) {
      console.log('install-manifest: ✅ 存在（打补丁后会自动同步哈希）');
    }
    closeAsar(cur);
    process.exit(0);
  }

  // ---------- 模式判断 ----------
  const AUTO = arg === 'auto' || arg === 'restore-config';
  const cfg = loadConfig();

  // ---------- 交互：字体名 ----------
  let fontInput = fontArg;
  if (AUTO) {
    fontInput = cfg.font || '';
    console.log('[自动模式] 字体: ' + (fontInput || '不改'));
    if (!fontInput && !cfg.theme) {
      console.error('\n✗ 没有记住任何设置。请先运行一次「改字体 + 配色」设置。');
      closeAsar(cur); process.exit(1);
    }
  }
  if (fontInput === undefined || fontInput === '') {
    const hint = cfg.font ? '（直接回车 = 用上次的「' + cfg.font + '」）' : '（直接回车 = 不改字体）';
    fontInput = await ask('[1/2] 字体名' + hint + '：');
    if (!fontInput.trim() && cfg.font) fontInput = cfg.font;
  }
  let F = null;
  if (fontInput && fontInput.trim()) {
    try { F = parseFontName(fontInput); }
    catch (e) { console.error('✗ ' + e.message); closeAsar(cur); process.exit(1); }
  }

  // ---------- 字体名有效性校验（防止静默回退）----------
  if (fontInput && fontInput.trim()) {
    const checkNames = fontInput.split(/[,，;；]/).map(s => s.trim()).filter(Boolean);
    for (const nm of checkNames) {
      const v = verifyFontName(nm);
      if (v.ok) continue;
      console.log('');
      console.log(v.known
        ? '⚠ 字体名校验：「' + nm + '」在系统里存在，但类型不对。'
        : '⚠ 字体名校验：系统里没找到「' + nm + '」。');
      console.log('  ' + v.warn);
      if (v.suggestion) console.log('  → 建议改用：' + v.suggestion);
      console.log('  说明：CSS 里名字对不上不会报错，只会静默回退默认字体（看着改了其实没生效）。');
      console.log('  正确名字可用工具箱 [5]「查字体真实名字」查询（认准 ★浏览器用名）。');
      if (!process.argv.includes('--force') && !process.argv.includes('-y') && !AUTO) {
        const go = await ask('  仍要继续吗？(y = 继续 / 直接回车 = 取消)：');
        if (!go || !go.toLowerCase().startsWith('y')) {
          console.log('  已取消，未做任何修改。');
          closeAsar(cur); process.exit(0);
        }
      }
    }
  }

  // ---------- 交互：配色 ----------
  let doTheme;
  if (AUTO) {
    doTheme = cfg.theme !== false;
    console.log('[自动模式] 配色: ' + (doTheme ? 'Claude 暖色' : '不改'));
  } else {
    const tHint = cfg.theme === false ? '，直接回车 = 不改' : '，直接回车 = 改';
    const themeAns = await ask('[2/2] 改成 Claude 暖色配色？(y/n' + tHint + ')：');
    if (themeAns && themeAns.trim()) doTheme = !themeAns.toLowerCase().startsWith('n');
    else doTheme = cfg.theme !== false;
  }

  console.log('----------------------------------------');
  console.log(F ? ('字体: ' + F.trim()) : '字体: 不改');
  console.log(doTheme ? '配色: 改为 Claude 暖色' : '配色: 不改');
  if (!F && !doTheme) { console.log('未选择任何改动，退出。'); closeAsar(cur); process.exit(0); }

  // ---------- 检查 / 关闭 asar 完整性校验开关（DRY 模式不改 exe）----------
  if (exePath && !DRY) {
    const fuseOn = isAsarIntegrityOn(exePath);
    if (fuseOn === true) {
      console.log('----------------------------------------');
      console.log('⚠ 检测到 ' + path.basename(exePath) + ' 开启了 asar 完整性校验，正在自动关闭...');
      const exeBackup = exePath + '.backup';
      try {
        const bs = ensureExeBackup(exePath);
        if (bs === 'created') console.log('  ✓ 已备份 ' + path.basename(exePath) + ' → ' + exeBackup);
        else if (bs === 'refreshed') console.log('  ✓ 检测到 WorkBuddy 已升级，exe 备份已刷新为新版');
        else console.log('  · exe 备份有效，跳过。');
      } catch (e) {
        console.error('  ✗ 备份 exe 失败: ' + e.message);
        console.error('  未做任何修改，你的 WorkBuddy 是安全的。');
        closeAsar(cur); process.exit(1);
      }
      const wire = findFuseWire(exePath);
      const byteOff = wire + FUSE_SENTINEL.length + 2 + FUSE_ASAR_INTEGRITY_INDEX;
      try {
        const rw = fs.openSync(exePath, 'r+');
        try { fs.writeSync(rw, Buffer.from([0x30]), 0, 1, byteOff); } finally { fs.closeSync(rw); }
      } catch (e) {
        if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
          console.error('\n✗ 无法修改 ' + path.basename(exePath) + '：文件被占用。');
          console.error('  请【完全退出 WorkBuddy】（右下角托盘图标右键 → 退出，不是关窗口），然后重试。');
          console.error('  未做任何修改，你的 WorkBuddy 现在是安全的。');
          closeAsar(cur); process.exit(1);
        }
        throw e;
      }
      if (isAsarIntegrityOn(exePath)) {
        console.error('✗ 关闭校验开关失败（回读仍为开启）。未改 asar，你的 WorkBuddy 是安全的。');
        closeAsar(cur); process.exit(1);
      }
      console.log('  ✓ 校验开关已关闭。');
    } else if (fuseOn === false) {
      console.log('· asar 校验开关已是关闭状态，可以直接修改界面。');
    }
  } else if (exePath && DRY) {
    const fuseOn = isAsarIntegrityOn(exePath);
    console.log('[dry-run] asar 校验开关当前状态: ' + (fuseOn === true ? '开启（正式运行时会自动关闭）' : fuseOn === false ? '已关闭' : '未检测到'));
  }

  // ---------- 决定基底：已打补丁就以备份为基底，避免重复叠加 ----------
  let base;
  const isAlreadyPatched = stat.font || stat.theme.length > 0;
  if (isAlreadyPatched) {
    if (fs.existsSync(backup)) {
      console.log('· 检测到已打过补丁 → 以原始备份为基底重新生成（不会重复叠加）');
      base = openAsar(backup);
      closeAsar(cur);
    } else {
      console.log('⚠ 检测到已打过补丁，但备份文件不存在，将基于当前文件修改。');
      base = cur;
    }
  } else {
    // 官方原版（可能是刚升级的新版）→ 刷新备份，并清理过期的 unpacked 备份
    if (!DRY) {
      fs.copyFileSync(target, backup);
      console.log('✓ 已备份当前原始文件 → ' + backup);
      if (fs.existsSync(bakRoot)) {
        try { fs.rmSync(bakRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    }
    base = cur;
  }

  const entries = listEntries(base);
  const patcher = F ? makePatcher(F) : null;

  let fontPatchedPacked = 0, fontPatchedUnpacked = 0, themePatched = 0;
  const themeTargets = [];
  const packed = [];
  const unpackedWrites = []; // { rel, diskPath, bakPath, buffer }

  function applyUiPatch(entryPath, rawStr) {
    let s2 = rawStr;
    let fontChanged = false;
    let themeChanged = false;

    if (patcher) {
      const before = s2;
      s2 = patcher(s2);
      if (s2 !== before) fontChanged = true;
    }

    if (doTheme && isTokenCss(entryPath, s2)) {
      const idx = s2.indexOf('/* ' + THEME_MARK);
      if (idx >= 0) s2 = s2.slice(0, idx).replace(/\s+$/, '');
      s2 = s2 + '\n' + CLAUDE_THEME_CSS;
      themeChanged = true;
    }

    if (entryPath === 'renderer/index.html' && !s2.includes(MARK)) {
      if (s2.includes('</style>')) s2 = s2.replace('</style>', '/* ' + MARK + ' */</style>');
      else if (s2.includes('</head>')) s2 = s2.replace('</head>', '<!-- ' + MARK + ' --></head>');
    }

    return { out: s2, modified: s2 !== rawStr, fontChanged, themeChanged };
  }

  for (const e of entries) {
    const isUI = e.path.startsWith('renderer/') && /\.(css|html)$/i.test(e.path);

    if (e.node.unpacked) {
      if (!isUI) {
        packed.push({ path: e.path, unpacked: true, node: e.node });
        continue;
      }
      const diskPath = path.join(meta.unpackedRoot, ...e.path.split('/'));
      const bakPath = path.join(bakUnpacked, ...e.path.split('/'));
      // 基底：若已打补丁且存在备份则用备份，否则用磁盘当前官方文件
      let rawBuf = null;
      if (isAlreadyPatched && fs.existsSync(bakPath)) {
        rawBuf = fs.readFileSync(bakPath);
      } else if (fs.existsSync(diskPath)) {
        rawBuf = fs.readFileSync(diskPath);
      }
      if (!rawBuf) {
        packed.push({ path: e.path, unpacked: true, node: e.node });
        continue;
      }
      const res = applyUiPatch(e.path, rawBuf.toString('utf8'));
      if (res.modified) {
        const newBuf = Buffer.from(res.out, 'utf8');
        if (res.fontChanged) fontPatchedUnpacked++;
        if (res.themeChanged) { themePatched++; themeTargets.push(e.path + ' [unpacked]'); }
        unpackedWrites.push({ rel: e.path, diskPath, bakPath, buffer: newBuf });
        const newNode = {
          size: newBuf.length,
          unpacked: true,
          integrity: calcIntegrity(newBuf),
        };
        packed.push({ path: e.path, unpacked: true, node: newNode });
      } else {
        packed.push({ path: e.path, unpacked: true, node: e.node });
      }
      continue;
    }

    // packed 条目
    let buf = readEntry(base, e.node);
    let modified = false;
    if (isUI) {
      const res = applyUiPatch(e.path, buf.toString('utf8'));
      if (res.modified) {
        modified = true;
        if (res.fontChanged) fontPatchedPacked++;
        if (res.themeChanged) { themePatched++; themeTargets.push(e.path); }
        buf = Buffer.from(res.out, 'utf8');
      }
    }
    packed.push({ path: e.path, buffer: buf, node: e.node, modified });
  }
  closeAsar(base);

  const totalFontPatched = fontPatchedPacked + fontPatchedUnpacked;
  console.log('----------------------------------------');
  console.log('共 ' + entries.length + ' 个条目');
  if (F) console.log('字体已修改: ' + totalFontPatched + ' 个文件（packed ' + fontPatchedPacked + ' + unpacked ' + fontPatchedUnpacked + '）');
  if (doTheme) console.log('配色挂载点: ' + (themeTargets.length ? themeTargets.join(', ') : '❌ 未找到'));

  if (totalFontPatched === 0 && themePatched === 0) {
    console.error('\n✗ 没有做任何修改。');
    if (F) console.error('  字体规则没命中 → WorkBuddy 的 UI 结构可能又变了。');
    if (doTheme) console.error('  没找到设计 token 文件（含 --wb-palette-brand-8 定义的 CSS）→ 配色挂载点又变了。');
    console.error('  请把上面的信息反馈给脚本作者，或运行 check 模式查看体检结果。');
    process.exit(1);
  }

  // ---------- 重算 offset，构建新 header ----------
  let offset = 0;
  const newHeader = { files: {} };
  for (const f of packed) {
    if (f.unpacked) {
      const nn = { size: f.node.size, unpacked: true };
      if (f.node.integrity) nn.integrity = f.node.integrity;
      setInHeader(newHeader.files, f.path, nn);
    } else {
      const nn = { size: f.buffer.length, offset: String(offset) };
      if (f.modified) nn.integrity = calcIntegrity(f.buffer);
      else if (f.node.integrity) nn.integrity = f.node.integrity;
      setInHeader(newHeader.files, f.path, nn);
      offset += f.buffer.length;
    }
  }

  const { sizeBuf, headerBuf } = serializeHeader(newHeader);
  const newFile = target + '.new';
  const out = fs.createWriteStream(newFile);
  out.write(sizeBuf);
  out.write(headerBuf);
  for (const f of packed) { if (!f.unpacked) out.write(f.buffer); }
  await new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); out.end(); });

  if (DRY) {
    console.log('\n[dry-run] 仅生成 ' + newFile + '，未替换原文件（可手动删除该文件）。');
    if (unpackedWrites.length > 0) {
      console.log('[dry-run] 计划同步写入 ' + unpackedWrites.length + ' 个 unpacked 文件（未实际写入）：');
      unpackedWrites.forEach(u => console.log('    ' + u.rel));
    }
    return;
  }

  // ---------- 写入 unpacked 文件（先备份原文件）----------
  for (const u of unpackedWrites) {
    try {
      if (!fs.existsSync(u.bakPath)) {
        fs.mkdirSync(path.dirname(u.bakPath), { recursive: true });
        fs.copyFileSync(u.diskPath, u.bakPath);
      }
      fs.writeFileSync(u.diskPath, u.buffer);
    } catch (e) {
      console.error('\n✗ 写入 unpacked 文件失败 ' + u.rel + ': ' + e.code + ' - ' + e.message);
      if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
        console.error('  请【完全退出 WorkBuddy】后重试（右下角托盘图标右键 → 退出）。');
      }
      try { fs.unlinkSync(newFile); } catch (_) { /* ignore */ }
      process.exit(1);
    }
  }

  // ---------- 原子替换 app.asar ----------
  try {
    fs.renameSync(newFile, target);
  } catch (e) {
    console.error('\n✗ 替换 app.asar 失败: ' + e.code + ' - ' + e.message);
    if (e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
      console.error('  请【完全退出 WorkBuddy】后重试（右下角托盘图标右键 → 退出）。');
    }
    process.exit(1);
  }

  // ---------- 同步 install-manifest.json ----------
  if (meta.manifestPath) {
    const ms = syncInstallManifest(meta.manifestPath, exePath, target, meta.appRoot);
    if (ms.updated && ms.updated.length > 0) {
      console.log('✓ 已同步更新 install-manifest.json（' + ms.updated.join(', ') + '）');
    }
  }

  // 记住这次的选择，WorkBuddy 更新后可一键恢复
  saveConfig({
    font: F ? fontInput.trim() : '',
    theme: doTheme,
    savedAt: new Date().toISOString(),
  });

  console.log('\n✓ 替换完成！请重新打开 WorkBuddy。');
  if (F) console.log('  字体已更换为 ' + F.trim() + '。');
  if (doTheme) console.log('  配色已改为 Claude 暖色。');
  console.log('  设置已记住。以后 WorkBuddy 更新后，双击 wb-toolbox.bat 选 [2] 即可一键恢复。');
  console.log('  如需还原，运行：node workbuddy-font-patcher.js restore');
  console.log('  如需体检，运行：node workbuddy-font-patcher.js check');
})().catch(e => { console.error('✗ 出错了：', e); process.exit(1); });
