#!/usr/bin/env node
'use strict';
// Build the mods' hotfix DLL: compile the C# sources in dll\src into dll\Assembly-CSharp.dll. That file is
// committed and shipped as-is (players get it with the install; nothing is compiled on their
// PCs), so run this after changing the source and commit both together.
//
//   node maintainer-tools/build-dll.js <folder with the game's dumped reference assemblies>
//
// The reference assemblies are the DummyDll folder an Il2CppDumper run produces from the game
// binary: only they have the types the hotfix DLL may reference, with the names and versions the
// game's AOT image knows. Every developer keeps a dump of their own; it is never committed.
// Compiling uses the .NET Framework C# compiler that ships with Windows (no SDK needed).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'dll', 'src');
const OUTPUT = path.join(ROOT, 'dll', 'Assembly-CSharp.dll');
// What the hotfix DLL may reference; every one must exist in the game's AOT image.
const REFERENCES = ['UnityEngine.CoreModule.dll'];

const dummyDir = process.argv[2];
if (!dummyDir || !fs.existsSync(path.join(dummyDir, 'mscorlib.dll'))) {
  console.error('Usage: node maintainer-tools/build-dll.js <DummyDll folder>');
  console.error('The folder must hold the game\'s dumped reference assemblies (Il2CppDumper output).');
  process.exit(1);
}
for (const name of REFERENCES) {
  if (!fs.existsSync(path.join(dummyDir, name))) {
    console.error(`${name} was not found in ${dummyDir}.`);
    process.exit(1);
  }
}
const sources = fs.readdirSync(SRC_DIR).filter((n) => n.endsWith('.cs')).sort();
if (!sources.length) throw new Error(`No C# sources in ${path.relative(ROOT, SRC_DIR)}.`);


function compiler() {
  const windows = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  for (const flavour of ['Framework64', 'Framework']) {
    const csc = path.join(windows, 'Microsoft.NET', flavour, 'v4.0.30319', 'csc.exe');
    if (fs.existsSync(csc)) return csc;
  }
  throw new Error('The .NET Framework C# compiler (csc.exe) was not found on this PC.');
}

const args = ['/nologo', '/target:library', '/optimize+', `/out:${OUTPUT}`,
  ...REFERENCES.map((name) => `/reference:${path.join(dummyDir, name)}`),
  ...sources.map((name) => path.join(SRC_DIR, name))];
const result = spawnSync(compiler(), args, { stdio: ['ignore', 'inherit', 'inherit'] });
if (result.error) throw result.error;
if (result.status) process.exit(result.status);
console.log(`Built ${path.relative(ROOT, OUTPUT)} from ${sources.length} source file(s) (${fs.statSync(OUTPUT).size} bytes).`);
console.log('Commit it together with dll\\src.');
