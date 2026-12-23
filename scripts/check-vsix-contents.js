#!/usr/bin/env node
/**
 * Fails when a packaged VSIX lacks a runtime module or required file, or holds
 * something that must never ship.
 *
 * Usage: node scripts/check-vsix-contents.js <file.vsix> (--pro|--free) [--target <platform>]
 *
 * The runtime module list is the set of `!node_modules/...` re-includes in
 * .vscodeignore. A module is required when it is installed on this machine, so
 * run this on the same platform that packaged the VSIX.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PREFIX = 'extension/';
const COMMON_FILES = [
  'package.json',
  'dist/extension.js',
  'dist/renderer_v2.js',
  'dist/chat-chart.js',
  'dist/sql-results.js',
  'dist/aws-iam.js',
  'dist/erd-webview.js',
];
const PRO_FILES = ['dist/nexql-bot.js', 'dist/nexql-bot.css'];

/** Entries of a zip file, read from its central directory (zip64 included). */
function readZip(file) {
  const data = fs.readFileSync(file);
  let end = data.length - 22;
  while (end >= 0 && data.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }
  if (end < 0) {
    throw new Error(`${file} is not a zip file`);
  }
  let count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    const end64 = Number(data.readBigUInt64LE(end - 20 + 8));
    count = Number(data.readBigUInt64LE(end64 + 32));
    offset = Number(data.readBigUInt64LE(end64 + 48));
  }

  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(`${file} has a damaged central directory`);
    }
    const nameLength = data.readUInt16LE(offset + 28);
    const name = data.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, {
      method: data.readUInt16LE(offset + 10),
      compressedSize: data.readUInt32LE(offset + 20),
      localOffset: data.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
  }

  const read = (name) => {
    const entry = entries.get(name);
    if (!entry) {
      return undefined;
    }
    const at = entry.localOffset;
    const start = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
    const body = data.subarray(start, start + entry.compressedSize);
    return (entry.method === 8 ? zlib.inflateRawSync(body) : body).toString('utf8');
  };

  return { names: [...entries.keys()], read };
}

/** Module names re-included by .vscodeignore; `@scope` means every package in it. */
function reincludedModules(ignoreText) {
  return ignoreText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('!node_modules/'))
    .map((line) => {
      const match = /^!node_modules\/((?:@[^/*]+\/)?[^/*]+)\/\*\*$/.exec(line);
      if (!match) {
        throw new Error(`Unsupported .vscodeignore re-include: ${line}`);
      }
      return match[1];
    });
}

function installedModules(root) {
  const modulesDir = path.join(root, 'node_modules');
  const names = reincludedModules(fs.readFileSync(path.join(root, '.vscodeignore'), 'utf8'));
  const expanded = names.flatMap((name) => {
    if (!name.startsWith('@') || name.includes('/')) {
      return [name];
    }
    const scope = path.join(modulesDir, name);
    return fs.existsSync(scope) ? fs.readdirSync(scope).map((child) => `${name}/${child}`) : [];
  });
  return expanded.filter((name) => fs.existsSync(path.join(modulesDir, name, 'package.json')));
}

/** The file `main` points at, relative to the module, if it exists on disk. */
function mainFile(moduleDir) {
  const { main } = JSON.parse(fs.readFileSync(path.join(moduleDir, 'package.json'), 'utf8'));
  if (typeof main !== 'string' || !main) {
    return undefined;
  }
  const found = [main, `${main}.js`, `${main}/index.js`].find((candidate) => {
    const full = path.join(moduleDir, candidate);
    return fs.existsSync(full) && fs.statSync(full).isFile();
  });
  return found && path.posix.normalize(found);
}

function filesUnder(dir, base = '') {
  if (!fs.existsSync(path.join(dir, base))) {
    return [];
  }
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) {
      return [];
    }
    const relative = path.posix.join(base, entry.name);
    return entry.isDirectory() ? filesUnder(dir, relative) : [relative];
  });
}

function forbiddenReason(name) {
  const relative = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name;
  const base = path.posix.basename(relative).toLowerCase();
  if (/^(packages|src)\//i.test(relative)) {
    return 'source tree';
  }
  if (base.startsWith('.env')) {
    return 'environment file';
  }
  if (/^pat($|-|\.)/.test(base) && !relative.startsWith('node_modules/')) {
    return 'token file';
  }
  // The tracked placeholders (README.md, .gitkeep) ship; anything else there is a vendored binary.
  if (
    /(^|\/)bin\/nexql-mcp(\.exe)?($|\/)/i.test(relative) &&
    base !== 'readme.md' &&
    base !== '.gitkeep'
  ) {
    return 'nexql-mcp binary';
  }
  return undefined;
}

/** Files of the extension that its manifest points at. VS Code skips a missing one without telling the user. */
function manifestFiles({ main, icon, contributes = {} }) {
  const icons = [...(contributes.commands || []), ...(contributes.languages || [])].map((c) => c.icon);
  const files = [
    main,
    icon,
    ...(contributes.grammars || []).map((g) => g.path),
    ...(contributes.languages || []).map((l) => l.configuration),
    ...(contributes.snippets || []).map((s) => s.path),
    ...Object.values(contributes.viewsContainers || {}).flat().map((v) => v.icon),
    ...icons.flatMap((i) => (i && typeof i === 'object' ? [i.light, i.dark] : [i])),
  ];
  return new Set(files.filter((f) => typeof f === 'string' && !f.startsWith('$(')).map((f) => path.posix.normalize(f)));
}

/** Returns a list of problems; empty means the VSIX is acceptable. */
function checkVsix(vsixPath, { root = path.resolve(__dirname, '..'), pro = false, target } = {}) {
  const zip = readZip(vsixPath);
  const names = new Set(zip.names);
  const problems = [];
  const requireFile = (relative, what) => {
    if (!names.has(PREFIX + relative)) {
      problems.push(`missing ${what}: ${PREFIX}${relative}`);
    }
  };

  for (const name of installedModules(root)) {
    requireFile(`node_modules/${name}/package.json`, `runtime module ${name}`);
    const main = mainFile(path.join(root, 'node_modules', name));
    if (main) {
      requireFile(`node_modules/${name}/${main}`, `entry point of runtime module ${name}`);
    }
  }

  const templates = filesUnder(path.join(root, 'templates'));
  if (pro) {
    const proTemplatesDir = path.join(root, 'packages', 'pro', 'templates');
    const proTemplates = filesUnder(proTemplatesDir);
    if (proTemplates.length === 0) {
      problems.push(`no pro templates found in ${proTemplatesDir}`);
    }
    templates.push(...proTemplates);
  }
  if (templates.length === 0) {
    problems.push(`no templates found under ${root}`);
  }
  for (const relative of new Set(templates)) {
    requireFile(`templates/${relative}`, 'template');
  }

  for (const relative of pro ? [...COMMON_FILES, ...PRO_FILES] : COMMON_FILES) {
    requireFile(relative, 'required file');
  }

  for (const relative of manifestFiles(JSON.parse(zip.read(`${PREFIX}package.json`) || '{}'))) {
    requireFile(relative, 'file named in package.json');
  }

  for (const name of zip.names) {
    const reason = forbiddenReason(name);
    if (reason) {
      problems.push(`forbidden ${reason}: ${name}`);
    }
  }

  if (target) {
    const manifest = zip.read('extension.vsixmanifest') || '';
    if (!manifest.includes(`TargetPlatform="${target}"`)) {
      problems.push(`VSIX is not targeted at ${target}`);
    }
  }

  return problems;
}

function main(argv) {
  const usage = 'Usage: check-vsix-contents.js <file.vsix> (--pro|--free) [--target <platform>]';
  const options = {};
  let vsixPath;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pro' || argv[i] === '--free') {
      options.pro = argv[i] === '--pro';
    } else if (argv[i] === '--target' && argv[i + 1]) {
      options.target = argv[++i];
    } else if (!vsixPath && !argv[i].startsWith('--')) {
      vsixPath = argv[i];
    } else {
      console.error(usage);
      return 2;
    }
  }
  if (!vsixPath || options.pro === undefined) {
    console.error(usage);
    return 2;
  }

  const problems = checkVsix(vsixPath, options);
  if (problems.length > 0) {
    console.error(`VSIX content check failed for ${vsixPath}:`);
    for (const problem of problems) {
      console.error(`  - ${problem}`);
    }
    return 1;
  }
  console.log(`VSIX content check passed for ${vsixPath}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { checkVsix, readZip, reincludedModules };
