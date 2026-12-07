const path = require('node:path');
const { createHash } = require('node:crypto');
const { directory, replaceFile, bytesAt, validKey, validBasename } = require('./vault.cjs');

function destinations(markdown) {
  const links = [];
  let offset = 0, fence = '';
  for (const line of markdown.split('\n')) {
    const startOfLine = offset;
    offset += line.length + 1;
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter && !fence) { fence = delimiter; continue; }
    if (fence) {
      if (delimiter?.[0] === fence[0] && delimiter.length >= fence.length && line.trim() === delimiter) fence = '';
      continue;
    }
    const prefix = /`+|\]\([ \t]*|^ {0,3}\[[^\]\n]+\]:[ \t]*/g;
    let match;
    while ((match = prefix.exec(line))) {
      if (match[0][0] === '`') {
        const closing = line.indexOf(match[0], prefix.lastIndex);
        if (closing >= 0) prefix.lastIndex = closing + match[0].length;
        continue;
      }
      const angled = line[prefix.lastIndex] === '<';
      const start = prefix.lastIndex + Number(angled);
      let end = start, depth = 0;
      for (; end < line.length; end++) {
        const char = line[end];
        if (char === '\\' && end + 1 < line.length) { end++; continue; }
        if (angled) { if (char === '>') break; }
        else if (char === '(') depth++;
        else if (char === ')') { if (depth === 0) break; depth--; }
        else if (/\s/.test(char)) break;
      }
      const raw = line.slice(start, end);
      const resource = /^(?:\.\.\/)?(assets\/[^/?#]+)([#?].*)?$/.exec(raw);
      if (!resource || (angled && line[end] !== '>')) continue;
      const unescaped = resource[1].replace(/\\([!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-])/g, '$1');
      let key;
      try { key = decodeURIComponent(unescaped.replace(/%(?![a-f\d]{2})/gi, '%25')); }
      catch { key = unescaped; }
      if (!validBasename(key.slice(7)) || !/\.(pdf|png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(key)) continue;
      links.push({ key, start: startOfLine + start, end: startOfLine + end, spelling: resource[1], suffix: resource[2] || '' });
      prefix.lastIndex = end;
    }
  }
  return links;
}
async function copyResource(vault, outputDirectory, key) {
  const data = Buffer.from(await vault.readAsset(key));
  const assetDir = path.join(outputDirectory, 'assets');
  await directory(assetDir);
  let filename = path.basename(key);
  let target = path.join(assetDir, filename);
  let contents = await bytesAt(target);
  if (contents && !contents.equals(data)) {
    filename = `${createHash('sha256').update(data).digest('hex').slice(0, 32)}${path.extname(filename)}`;
    target = path.join(assetDir, filename);
    contents = await bytesAt(target);
    if (contents && !contents.equals(data)) throw new Error('导出目录包含冲突的附件，请选择另一处导出位置。');
  }
  if (contents === null) await replaceFile(target, data);
  return `assets/${filename}`;
}
async function writeExport(vault, destination, markdown) {
  if (typeof markdown !== 'string') throw new Error('无效的导出正文');
  const outputDirectory = path.dirname(destination);
  const relative = path.relative(vault.path, destination).split(path.sep).join('/');
  if (validKey(relative) || relative.startsWith('assets/') || relative.startsWith('.chenxi/')) {
    throw new Error('请选择库内源文件以外的导出位置，以保留碎片锚点。');
  }
  const targets = new Map();
  let body = '', processed = 0;
  for (const { key, start, end, spelling, suffix } of destinations(markdown)) {
    if (!targets.has(key)) targets.set(key, await copyResource(vault, outputDirectory, key));
    const output = targets.get(key);
    body += markdown.slice(processed, start) + (output === key ? spelling : output) + suffix;
    processed = end;
  }
  await replaceFile(destination, body + markdown.slice(processed));
}
module.exports = { writeExport };
