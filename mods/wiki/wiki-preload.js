'use strict';
// The only calls the wiki page (wiki.html) can make (sandboxed; see wiki.js window()).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wiki', {
  search: (q, type) => ipcRenderer.invoke('wiki:search', q, type),
  entry: (i) => ipcRenderer.invoke('wiki:entry', i),
  ref: (key) => ipcRenderer.invoke('wiki:ref', key),
  state: () => ipcRenderer.invoke('wiki:state'),
  kiboModel: (prefab, variants) => ipcRenderer.invoke('wiki:kibo-model', prefab, variants),
  starlitTexture: (texture) => ipcRenderer.invoke('wiki:starlit-texture', texture),
  hide: () => ipcRenderer.send('wiki:hide'),
  onState: (fn) => ipcRenderer.on('wiki:state', (_e, s) => fn(s)),
  onFocus: (fn) => ipcRenderer.on('wiki:focus', () => fn()),
});
